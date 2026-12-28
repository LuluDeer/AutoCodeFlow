/**
 * Offline, Zero-Exfiltration Local Binary & Structured Document Preview Pane.
 *
 * Inspired by R9 local binary preview + reading-state preservation + excerpt-to-agent:
 *  - **Raster Images** (`.png`/`.jpg`/`.jpeg`/`.webp`/`.gif`/`.svg` local `data:`/`blob:` URL):
 *    theme-aware checkerboard canvas, `50%`/`100%`/`150%`/`200%` zoom controls, natural
 *    dimensions & byte-size pills. Strictly rejects remote `http(s):` / `javascript:` URLs.
 *  - **CSV / TSV Tables**: zero-dep RFC-4180 parser with capped windowed grid, multi-row
 *    checkbox & Shift+Click range selection, and **"Quote Selected Rows to Agent"** emitting
 *    a locally redacted Markdown table strictly `<= 4096` UTF-8 bytes.
 *  - **PDF / DOCX / XLSX Meta & Extracted Preview**: offline metadata bar, page/sheet
 *    selector, `(sessionId, relPath)` reading-state persistence (`saveReadingState` /
 *    `loadReadingState` surviving file hot reloads), and **"Quote Excerpt to Agent"**
 *    (selection-aware or current page/sheet excerpt, locally redacted `<= 4096` UTF-8 bytes).
 *
 * Design System & Security Guardrails:
 *  - 100% Tailwind v4 semantic tokens (light & dark AA contrast), explicit targeted
 *    transitions only (`transition-colors` / `transition-transform`),
 *    `motion-reduce:transition-none`, zero AntD, zero external network requests.
 *  - Self-contained bilingual ZH/EN copy via `getRendererLocale()`.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, ChevronLeft, ChevronRight, FileSpreadsheet, FileText, FolderOpen,
  Image as ImageIcon, Info, Quote, ShieldCheck, Table2, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { Badge, cn } from '../../ui';
import { requestWorkbenchPrefill } from '../../components/shell/desktop-workstation-events';
import { REDACTED_PLACEHOLDER, redactSensitiveText } from '../../utils/smart-error-detector';
import { utf8ByteLength } from '../git-hunk-parser';
import { formatFileSize } from './shared';

type PreviewLocale = 'zh' | 'en';
type ZoomLevel = 50 | 100 | 150 | 200;
export type BinaryPreviewKind = 'image' | 'csv' | 'tsv' | 'pdf' | 'docx' | 'xlsx' | 'unsupported';

export const BINARY_PREVIEW_ZOOM_LEVELS: readonly ZoomLevel[] = [50, 100, 150, 200] as const;
export const BINARY_PREVIEW_QUOTE_MAX_BYTES = 4 * 1024;

const CSV_PREVIEW_MAX_ROWS = 500;
const CSV_PREVIEW_MAX_COLS = 64;
const CSV_INITIAL_VISIBLE_ROWS = 120;
const CSV_VISIBLE_ROW_STEP = 120;
const READING_STATE_STORAGE_PREFIX = 'acf.desktop.binaryPreview.v1:';
const READING_STATE_MAX_ENTRIES = 200;

export interface BinaryPreviewReadingState {
  page?: number; sheetIndex?: number; sheetName?: string; scrollTop?: number; zoom?: ZoomLevel; updatedAt: number;
}
export interface ReadingStateStorageLike {
  getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem?(key: string): void;
}
export interface BinaryPreviewDocumentMeta {
  title?: string; author?: string; pageCount?: number; sheetCount?: number; wordCount?: number; modifiedAt?: string; mimeType?: string;
}
export interface BinaryPreviewPage { pageNumber: number; title?: string; text: string; }
export interface BinaryPreviewSheet {
  name: string; headers?: readonly string[]; rows?: readonly (readonly string[])[]; text?: string; totalRows?: number;
}
export interface BinaryPreviewAgentPayload {
  kind: 'binary-csv-rows' | 'binary-document-excerpt'; chipLabel: string; promptText: string; snippet: string;
  bytes: number; truncated: boolean; redactionCount: number; path: string; page?: number; sheetName?: string; selectedRowCount?: number;
}
export interface BinaryPreviewPaneProps {
  path: string; size: number; sessionId?: string; kind?: BinaryPreviewKind; mimeType?: string;
  mediaUrl?: string; imageDimensions?: { width: number; height: number }; content?: string;
  pages?: readonly BinaryPreviewPage[]; sheets?: readonly BinaryPreviewSheet[]; documentMeta?: BinaryPreviewDocumentMeta;
  readingStateStorage?: ReadingStateStorageLike; onQuoteToAgent?: (payload: BinaryPreviewAgentPayload) => void;
  onReveal?: () => void; revealReady?: boolean; onClose?: () => void; locale?: PreviewLocale; className?: string;
}
export interface ParsedDelimitedTable {
  headers: string[]; rows: string[][]; totalDataRows: number; truncatedRows: boolean; truncatedCols: boolean; delimiter: ',' | '\t';
}

const ZH_TEXTS = {
  regionAria: '本地二进制与文档离线预览',
  offlineBadge: '纯本地离线',
  zoomGroupAria: '图片缩放倍率',
  zoomOutLabel: '缩小',
  zoomInLabel: '放大',
  imageDimensions: (w: number, h: number) => `${w} × ${h} px`,
  imageMissing: '暂无本地图片数据可预览',
  imageBlockedRemote: '已拦截非本地图片地址（仅允许离线 data:/blob: 本地数据）',
  revealLabel: '在系统文件管理器中定位',
  closeLabel: '关闭预览',
  csvSelectAll: '全选可见行',
  csvClearSelection: '清空选择',
  csvSelectedCount: (n: number) => `已选 ${n} 行`,
  csvQuoteRows: '引用选中行给 Agent',
  csvQuoteRowsEmptyTitle: '先勾选至少一行数据后再引用给 Agent',
  csvEmpty: '表格为空或未解析出数据行',
  csvTruncated: (shown: number, total: number) => `表格较大，已安全截断至前 ${shown} 行（共 ${total} 行）`,
  csvShowMore: (rem: number) => `展开更多行（剩余 ${rem} 行）`,
  csvRowNumberHeader: '#',
  docPageLabel: (p: number, total: number) => `第 ${p} / ${total} 页`,
  docPrevPage: '上一页',
  docNextPage: '下一页',
  docPageSelectAria: '选择预览页码',
  docSheetTabsAria: '工作表切换',
  docQuoteExcerpt: '引用摘录给 Agent',
  docQuoteExcerptEmptyTitle: '当前页/工作表暂无可引用的文本摘录',
  docEmptyPreview: '当前页未提取到可展示的文本内容',
  docMetaPages: (n: number) => `${n} 页`,
  docMetaSheets: (n: number) => `${n} 个工作表`,
  docMetaWords: (n: number) => `${n.toLocaleString('en-US')} 词`,
  docReadingRestored: '已恢复阅读位置',
  redactedBadge: (n: number) => `已脱敏 ${n} 处`,
  sentFeedback: (label: string) => `已引用 ${label}`,
  capBadge: '≤4 KB',
  unsupportedTitle: '当前二进制文件暂不支持内联预览',
  unsupportedHint: '可点击下方按钮在系统文件管理器中查看该本地文件',
};
type BinaryPreviewTexts = typeof ZH_TEXTS;
const EN_TEXTS: BinaryPreviewTexts = {
  regionAria: 'Offline local binary and document preview',
  offlineBadge: 'Local Offline',
  zoomGroupAria: 'Image zoom level',
  zoomOutLabel: 'Zoom out',
  zoomInLabel: 'Zoom in',
  imageDimensions: (w, h) => `${w} × ${h} px`,
  imageMissing: 'No local image data available to preview',
  imageBlockedRemote: 'Blocked non-local image URL (offline data:/blob: only)',
  revealLabel: 'Reveal in file manager',
  closeLabel: 'Close preview',
  csvSelectAll: 'Select visible',
  csvClearSelection: 'Clear',
  csvSelectedCount: (n) => `${n} selected`,
  csvQuoteRows: 'Quote Selected Rows to Agent',
  csvQuoteRowsEmptyTitle: 'Select at least one row to quote to Agent',
  csvEmpty: 'Table is empty or contains no data rows',
  csvTruncated: (shown, total) => `Showing first ${shown} of ${total} rows for safety`,
  csvShowMore: (rem) => `Show more rows (${rem} remaining)`,
  csvRowNumberHeader: '#',
  docPageLabel: (p, total) => `Page ${p} / ${total}`,
  docPrevPage: 'Previous page',
  docNextPage: 'Next page',
  docPageSelectAria: 'Select preview page',
  docSheetTabsAria: 'Workbook sheets',
  docQuoteExcerpt: 'Quote Excerpt to Agent',
  docQuoteExcerptEmptyTitle: 'No extractable text available on current page or sheet',
  docEmptyPreview: 'No extracted text preview available for this page',
  docMetaPages: (n) => `${n} ${n === 1 ? 'page' : 'pages'}`,
  docMetaSheets: (n) => `${n} ${n === 1 ? 'sheet' : 'sheets'}`,
  docMetaWords: (n) => `${n.toLocaleString('en-US')} words`,
  docReadingRestored: 'Reading state restored',
  redactedBadge: (n) => `${n} redacted`,
  sentFeedback: (label) => `Quoted ${label}`,
  capBadge: '<= 4 KB',
  unsupportedTitle: 'Inline preview is not available for this binary format',
  unsupportedHint: 'Reveal the local file in your file manager to inspect it',
};
export const BINARY_PREVIEW_TEXTS: Readonly<Record<PreviewLocale, BinaryPreviewTexts>> = { zh: ZH_TEXTS, en: EN_TEXTS };

// ── File Type Detection & Offline Media URL Guard ────────────────────────────

const EXT_KIND_MAP: Readonly<Record<string, BinaryPreviewKind>> = {
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', svg: 'image',
  csv: 'csv', tsv: 'tsv', pdf: 'pdf', docx: 'docx', doc: 'docx', xlsx: 'xlsx', xls: 'xlsx',
};
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml)(?:;charset=[a-z0-9-]+)?(?:;base64)?,/i;
const SAFE_LOCAL_BLOB_RE = /^blob:(?:null|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?|file:\/\/|app:\/\/)?\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=-]+$/i;

function getFileExtension(filePath: string): string {
  const base = filePath.replace(/\\/g, '/').split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
}

export function detectBinaryPreviewKind(filePath: string, mimeType?: string): BinaryPreviewKind {
  const byExt = EXT_KIND_MAP[getFileExtension(filePath || '')];
  if (byExt) return byExt;
  const mime = (mimeType || '').toLowerCase().trim();
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'text/csv') return 'csv';
  if (mime === 'text/tab-separated-values') return 'tsv';
  if (mime === 'application/pdf') return 'pdf';
  if (mime.includes('wordprocessingml') || mime === 'application/msword') return 'docx';
  if (mime.includes('spreadsheetml') || mime === 'application/vnd.ms-excel') return 'xlsx';
  return 'unsupported';
}

export function isBinaryPreviewablePath(filePath: string, mimeType?: string): boolean {
  return detectBinaryPreviewKind(filePath, mimeType) !== 'unsupported';
}

/** Allows offline `data:image/...` & local `blob:` URLs only; blocks all remote/script URLs. */
export function isSafeLocalMediaUrl(url: string | undefined | null): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  return trimmed.length > 0 && (SAFE_DATA_IMAGE_RE.test(trimmed) || SAFE_LOCAL_BLOB_RE.test(trimmed));
}

// ── Preserved Reading State (Keyed by sessionId + relPath) ───────────────────

const readingStateMemoryCache = new Map<string, BinaryPreviewReadingState>();
const normalizeRelPath = (relPath: string): string => relPath.replace(/\\/g, '/').replace(/^\.\//, '').trim();

export function makeReadingStateKey(sessionId: string, relPath: string): string {
  const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : '__default__';
  return `${READING_STATE_STORAGE_PREFIX}${encodeURIComponent(sid)}::${encodeURIComponent(normalizeRelPath(relPath || ''))}`;
}

function getDefaultStorage(): ReadingStateStorageLike | null {
  try { return typeof window !== 'undefined' ? (window.localStorage ?? null) : null; }
  catch { return null; }
}

function sanitizeReadingState(raw: unknown): BinaryPreviewReadingState | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const out: BinaryPreviewReadingState = {
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now(),
  };
  if (typeof rec.page === 'number' && Number.isFinite(rec.page) && rec.page >= 1) out.page = Math.floor(rec.page);
  if (typeof rec.sheetIndex === 'number' && Number.isFinite(rec.sheetIndex) && rec.sheetIndex >= 0) out.sheetIndex = Math.floor(rec.sheetIndex);
  if (typeof rec.sheetName === 'string' && rec.sheetName.trim()) out.sheetName = rec.sheetName.slice(0, 128);
  if (typeof rec.scrollTop === 'number' && Number.isFinite(rec.scrollTop) && rec.scrollTop >= 0) out.scrollTop = Math.floor(rec.scrollTop);
  if (rec.zoom === 50 || rec.zoom === 100 || rec.zoom === 150 || rec.zoom === 200) out.zoom = rec.zoom;
  return out;
}

export function saveReadingState(
  sessionId: string,
  relPath: string,
  state: Omit<BinaryPreviewReadingState, 'updatedAt'> & { updatedAt?: number },
  storage?: ReadingStateStorageLike,
): void {
  if (!relPath || !relPath.trim()) return;
  const key = makeReadingStateKey(sessionId, relPath);
  const sanitized = sanitizeReadingState({ ...state, updatedAt: state.updatedAt ?? Date.now() });
  if (!sanitized) return;
  readingStateMemoryCache.delete(key);
  readingStateMemoryCache.set(key, sanitized);
  if (readingStateMemoryCache.size > READING_STATE_MAX_ENTRIES) {
    const oldest = readingStateMemoryCache.keys().next().value;
    if (typeof oldest === 'string') readingStateMemoryCache.delete(oldest);
  }
  try { (storage ?? getDefaultStorage())?.setItem(key, JSON.stringify(sanitized)); } catch { /* ignore quota */ }
}

export function loadReadingState(
  sessionId: string,
  relPath: string,
  storage?: ReadingStateStorageLike,
): BinaryPreviewReadingState | null {
  if (!relPath || !relPath.trim()) return null;
  const key = makeReadingStateKey(sessionId, relPath);
  if (storage) {
    try { const raw = storage.getItem(key); return raw ? sanitizeReadingState(JSON.parse(raw)) : null; }
    catch { return null; }
  }
  const cached = readingStateMemoryCache.get(key);
  if (cached) return { ...cached };
  try {
    const raw = getDefaultStorage()?.getItem(key);
    const parsed = raw ? sanitizeReadingState(JSON.parse(raw)) : null;
    if (parsed) readingStateMemoryCache.set(key, parsed);
    return parsed ? { ...parsed } : null;
  } catch { return null; }
}

export function clearReadingState(sessionId: string, relPath: string, storage?: ReadingStateStorageLike): void {
  const key = makeReadingStateKey(sessionId, relPath);
  readingStateMemoryCache.delete(key);
  try { (storage ?? getDefaultStorage())?.removeItem?.(key); } catch { /* ignore */ }
}

// ── Zero-Dep RFC-4180 CSV / TSV Parser ───────────────────────────────────────

export function parseDelimitedTable(
  rawText: string,
  options: { delimiter?: ',' | '\t'; maxRows?: number; maxCols?: number } = {},
): ParsedDelimitedTable {
  const delimiter: ',' | '\t' = options.delimiter === '\t' ? '\t' : ',';
  const maxRows = typeof options.maxRows === 'number' && Number.isFinite(options.maxRows)
    ? Math.max(1, Math.min(2000, Math.floor(options.maxRows))) : CSV_PREVIEW_MAX_ROWS;
  const maxCols = typeof options.maxCols === 'number' && Number.isFinite(options.maxCols)
    ? Math.max(1, Math.min(256, Math.floor(options.maxCols))) : CSV_PREVIEW_MAX_COLS;

  if (typeof rawText !== 'string' || rawText.length === 0) {
    return { headers: [], rows: [], totalDataRows: 0, truncatedRows: false, truncatedCols: false, delimiter };
  }
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;

  let headers: string[] = [];
  const rows: string[][] = [];
  let hasHeader = false, totalDataRows = 0, truncatedRows = false, truncatedCols = false;
  let currentRow: string[] = [], field = '', inQuotes = false, fieldStart = true;

  const pushField = (): void => {
    if (currentRow.length < maxCols) currentRow.push(field); else truncatedCols = true;
    field = ''; fieldStart = true;
  };
  const finishRow = (): void => {
    pushField();
    if (currentRow.length === 1 && currentRow[0] === '' && hasHeader) { currentRow = []; return; }
    if (!hasHeader) { hasHeader = true; headers = currentRow; }
    else { totalDataRows += 1; if (rows.length < maxRows) rows.push(currentRow); else truncatedRows = true; }
    currentRow = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
      continue;
    }
    if (fieldStart && ch === '"') { inQuotes = true; fieldStart = false; continue; }
    if (ch === delimiter) { pushField(); continue; }
    if (ch === '\r' || ch === '\n') { if (ch === '\r' && text[i + 1] === '\n') i += 1; finishRow(); continue; }
    field += ch; fieldStart = false;
  }
  if (field.length > 0 || currentRow.length > 0) finishRow();

  const colCount = Math.min(maxCols, Math.max(headers.length, ...rows.map((r) => r.length), 0));
  while (headers.length < colCount) headers.push(`Col ${headers.length + 1}`);
  for (const row of rows) while (row.length < colCount) row.push('');
  return { headers, rows, totalDataRows, truncatedRows, truncatedCols, delimiter };
}

// ── UTF-8 Bounded Redacted Quote Formatters (<= 4 KiB) ───────────────────────

const clampQuoteMaxBytes = (raw?: number): number =>
  typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(BINARY_PREVIEW_QUOTE_MAX_BYTES, Math.max(256, Math.floor(raw)))
    : BINARY_PREVIEW_QUOTE_MAX_BYTES;

const formatRedactionSuffix = (count: number, locale: PreviewLocale): string =>
  count <= 0 ? '' : locale === 'en'
    ? ` (${count} sensitive ${count === 1 ? 'item' : 'items'} locally redacted)`
    : `（已本地脱敏 ${count} 处敏感信息）`;

function truncateUtf8Safe(text: string, maxBytes: number): { text: string; truncated: boolean; bytes: number } {
  const initialBytes = utf8ByteLength(text);
  if (initialBytes <= maxBytes) return { text, truncated: false, bytes: initialBytes };
  const suffix = '\n…';
  const budget = Math.max(0, maxBytes - utf8ByteLength(suffix));
  let used = 0;
  let cut = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    const isPair = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length
      && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff;
    const charBytes = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : isPair ? 4 : 3;
    if (used + charBytes > budget) break;
    used += charBytes;
    i += isPair ? 2 : 1;
    cut = i;
  }
  const markerStart = text.lastIndexOf(REDACTED_PLACEHOLDER, cut);
  if (markerStart !== -1 && markerStart + REDACTED_PLACEHOLDER.length > cut) cut = markerStart;
  const out = `${text.slice(0, cut).trimEnd()}${suffix}`;
  return { text: out, truncated: true, bytes: utf8ByteLength(out) };
}

export function formatCsvRowsForAgentPrompt(options: {
  path: string; headers: readonly string[]; rows: readonly (readonly string[])[];
  selectedRowIndices: readonly number[]; sheetName?: string; locale?: PreviewLocale; maxBytes?: number;
}): BinaryPreviewAgentPayload | null {
  const uniqueSorted = [...new Set(options.selectedRowIndices)]
    .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < options.rows.length)
    .sort((a, b) => a - b);
  if (uniqueSorted.length === 0) return null;

  const locale: PreviewLocale = options.locale === 'en' ? 'en' : 'zh';
  const maxBytes = clampQuoteMaxBytes(options.maxBytes);
  const safePath = normalizeRelPath(options.path || 'table.csv').slice(0, 160);
  const sheetSuffix = options.sheetName ? ` [${options.sheetName.slice(0, 48)}]` : '';
  const colCount = Math.max(options.headers.length, ...uniqueSorted.map((i) => options.rows[i].length), 1);

  let totalRedactions = 0;
  const redactCell = (value: string): string => {
    const res = redactSensitiveText(String(value ?? ''));
    totalRedactions += res.redactionCount;
    return res.text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
  };

  const headerCells = Array.from({ length: colCount }, (_, c) => redactCell(options.headers[c] ?? `Col ${c + 1}`));
  const headerLine = `| # | ${headerCells.join(' | ')} |`;
  const dividerLine = `| --- | ${headerCells.map(() => '---').join(' | ')} |`;
  const rowLines = uniqueSorted.map((rowIdx) =>
    `| ${rowIdx + 1} | ${Array.from({ length: colCount }, (_, c) => redactCell(options.rows[rowIdx][c] ?? '')).join(' | ')} |`,
  );

  const chipLabel = `${safePath}${sheetSuffix} (${uniqueSorted.length} ${locale === 'en' ? (uniqueSorted.length === 1 ? 'row' : 'rows') : '行'})`;
  const note = formatRedactionSuffix(totalRedactions, locale);
  const lead = locale === 'en'
    ? `Quoted table rows from \`${safePath}\`${sheetSuffix}${note}:`
    : `引用本地表格选中行 \`${safePath}\`${sheetSuffix}${note}：`;
  const omittedNote = (n: number): string =>
    locale === 'en' ? `\n… (${n} more rows omitted to fit 4 KB limit)` : `\n…（已截断其余 ${n} 行以满足 4 KB 上限）`;

  const includedRows: string[] = [];
  let truncated = false;
  let runningBytes = utf8ByteLength(`${lead}\n\n${headerLine}\n${dividerLine}`);
  for (let i = 0; i < rowLines.length; i += 1) {
    const lineBytes = utf8ByteLength(`\n${rowLines[i]}`);
    const remAfter = rowLines.length - (i + 1);
    const reserve = remAfter > 0 ? utf8ByteLength(omittedNote(remAfter)) : 0;
    if (runningBytes + lineBytes + reserve <= maxBytes) { includedRows.push(rowLines[i]); runningBytes += lineBytes; }
    else { truncated = true; break; }
  }

  const tableBody = includedRows.length > 0 ? `${headerLine}\n${dividerLine}\n${includedRows.join('\n')}` : `${headerLine}\n${dividerLine}`;
  const omitted = rowLines.length - includedRows.length;
  const rawPrompt = `${lead}\n\n${tableBody}${omitted > 0 ? omittedNote(omitted) : ''}`;
  const finalPrompt = utf8ByteLength(rawPrompt) <= maxBytes ? rawPrompt : ((truncated = true), truncateUtf8Safe(rawPrompt, maxBytes).text);

  return {
    kind: 'binary-csv-rows', chipLabel, promptText: finalPrompt,
    snippet: utf8ByteLength(tableBody) <= maxBytes ? tableBody : truncateUtf8Safe(tableBody, maxBytes).text,
    bytes: utf8ByteLength(finalPrompt), truncated, redactionCount: totalRedactions,
    path: safePath, sheetName: options.sheetName, selectedRowCount: uniqueSorted.length,
  };
}

export function formatDocumentExcerptForAgentPrompt(options: {
  path: string; kind: BinaryPreviewKind; excerpt: string;
  page?: number; totalPages?: number; sheetName?: string; locale?: PreviewLocale; maxBytes?: number;
}): BinaryPreviewAgentPayload | null {
  const rawText = typeof options.excerpt === 'string' ? options.excerpt.trim() : '';
  if (!rawText) return null;

  const locale: PreviewLocale = options.locale === 'en' ? 'en' : 'zh';
  const maxBytes = clampQuoteMaxBytes(options.maxBytes);
  const safePath = normalizeRelPath(options.path || 'document').slice(0, 160);
  const redacted = redactSensitiveText(rawText);
  const loc = options.sheetName ? `[${options.sheetName.slice(0, 48)}]`
    : typeof options.page === 'number' && options.page >= 1
      ? (typeof options.totalPages === 'number' && options.totalPages >= options.page ? `p.${options.page}/${options.totalPages}` : `p.${options.page}`)
      : options.kind.toUpperCase();

  const chipLabel = `${safePath} (${loc})`;
  const note = formatRedactionSuffix(redacted.redactionCount, locale);
  const lead = locale === 'en'
    ? `Quoted local document excerpt \`${chipLabel}\`${note}:`
    : `引用本地文档摘录 \`${chipLabel}\`${note}：`;
  const fenceOpen = '\n```text\n';
  const fenceClose = '\n```';
  const bounded = truncateUtf8Safe(redacted.text, Math.max(16, maxBytes - utf8ByteLength(`${lead}${fenceOpen}${fenceClose}`)));
  const candidate = `${lead}${fenceOpen}${bounded.text}${fenceClose}`;
  const finalPrompt = utf8ByteLength(candidate) <= maxBytes ? candidate : truncateUtf8Safe(candidate, maxBytes).text;

  return {
    kind: 'binary-document-excerpt', chipLabel, promptText: finalPrompt, snippet: bounded.text,
    bytes: utf8ByteLength(finalPrompt), truncated: bounded.truncated || finalPrompt !== candidate,
    redactionCount: redacted.redactionCount, path: safePath, page: options.page, sheetName: options.sheetName,
  };
}

// ── Styling Constants & Helpers (Semantic Tokens, Targeted Transitions) ──────

const ACTION_BTN_BASE =
  'inline-flex h-6 min-h-[var(--control-h-xs)] shrink-0 items-center gap-1 rounded-sm px-2 text-ui-xs font-medium leading-none '
  + 'transition-colors duration-fast ease-standard motion-reduce:transition-none select-none cursor-pointer '
  + 'disabled:pointer-events-none disabled:opacity-45 '
  + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-panel';

const ICON_BTN_BASE =
  'inline-flex h-6 min-h-[var(--control-h-xs)] items-center justify-center rounded-sm px-1.5 text-ui-xs text-fg-muted '
  + 'transition-colors duration-fast ease-standard motion-reduce:transition-none cursor-pointer '
  + 'hover:bg-menu-hover hover:text-fg-primary disabled:pointer-events-none disabled:opacity-45 '
  + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-panel';

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--surface-sidebar)',
  backgroundImage:
    'linear-gradient(45deg, color-mix(in srgb, var(--fg-primary) 7%, transparent) 25%, transparent 25%), '
    + 'linear-gradient(-45deg, color-mix(in srgb, var(--fg-primary) 7%, transparent) 25%, transparent 25%), '
    + 'linear-gradient(45deg, transparent 75%, color-mix(in srgb, var(--fg-primary) 7%, transparent) 75%), '
    + 'linear-gradient(-45deg, transparent 75%, color-mix(in srgb, var(--fg-primary) 7%, transparent) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
};

const formatBadgeLabel = (kind: BinaryPreviewKind, filePath: string): string =>
  kind === 'image' ? (getFileExtension(filePath).toUpperCase() || 'IMG')
    : kind !== 'unsupported' ? kind.toUpperCase()
      : (getFileExtension(filePath).slice(0, 6).toUpperCase() || 'BIN');

function normalizePages(pages: readonly BinaryPreviewPage[] | undefined, content: string): BinaryPreviewPage[] {
  if (Array.isArray(pages) && pages.length > 0) {
    return pages.map((p, i) => ({
      pageNumber: typeof p.pageNumber === 'number' && p.pageNumber >= 1 ? Math.floor(p.pageNumber) : i + 1,
      title: p.title,
      text: typeof p.text === 'string' ? p.text : '',
    }));
  }
  return content.length > 0
    ? content.split('\f').map((part, i) => ({ pageNumber: i + 1, text: part.trim() }))
    : [{ pageNumber: 1, text: '' }];
}

function normalizeSheets(sheets: readonly BinaryPreviewSheet[] | undefined, content: string): BinaryPreviewSheet[] {
  if (Array.isArray(sheets) && sheets.length > 0) {
    return sheets.map((s, i) => ({ name: s.name?.trim() || `Sheet ${i + 1}`, headers: s.headers, rows: s.rows, text: s.text, totalRows: s.totalRows }));
  }
  return [{ name: 'Sheet1', text: content }];
}

function readSelectionInsideContainer(container: HTMLElement | null): string {
  if (!container || typeof window === 'undefined' || typeof window.getSelection !== 'function') return '';
  try {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !sel.anchorNode || !sel.focusNode) return '';
    return container.contains(sel.anchorNode) && container.contains(sel.focusNode) ? sel.toString().trim() : '';
  } catch { return ''; }
}

// ── Top-Level Sub-Views ──────────────────────────────────────────────────────

function BinaryImageView(props: {
  path: string; size: number; zoom: ZoomLevel; dims: { width: number; height: number } | null;
  safeMediaUrl: string | null; blockedRemoteMedia: boolean; copy: BinaryPreviewTexts;
  scrollRef: React.RefObject<HTMLDivElement | null>; onScroll: (e: React.UIEvent<HTMLDivElement>) => void;
  onZoomChange: (z: ZoomLevel) => void; onStepZoom: (dir: -1 | 1) => void; onDimensionsLoad: (d: { width: number; height: number }) => void;
}): React.JSX.Element {
  const { path, size, zoom, dims, safeMediaUrl, blockedRemoteMedia, copy } = props;
  const zoomIdx = BINARY_PREVIEW_ZOOM_LEVELS.indexOf(zoom);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="binary-preview-image-view">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-sidebar/70 px-2.5 py-1.5" data-testid="binary-preview-image-toolbar">
        <div className="inline-flex items-center gap-0.5 rounded-md border border-border-subtle bg-panel p-0.5" role="group" aria-label={copy.zoomGroupAria}>
          <button type="button" className={ICON_BTN_BASE} disabled={zoomIdx <= 0} aria-label={copy.zoomOutLabel} title={copy.zoomOutLabel} data-testid="binary-preview-zoom-out" onClick={() => props.onStepZoom(-1)}><ZoomOut className="size-3.5" aria-hidden="true" /></button>
          {BINARY_PREVIEW_ZOOM_LEVELS.map((level) => (
            <button key={level} type="button" aria-pressed={zoom === level} data-testid={`binary-preview-zoom-${level}`} onClick={() => props.onZoomChange(level)}
              className={cn(ACTION_BTN_BASE, 'px-1.5 font-mono tabular-nums', zoom === level ? 'bg-card-selected text-fg-primary font-semibold' : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary')}>{`${level}%`}</button>
          ))}
          <button type="button" className={ICON_BTN_BASE} disabled={zoomIdx >= BINARY_PREVIEW_ZOOM_LEVELS.length - 1} aria-label={copy.zoomInLabel} title={copy.zoomInLabel} data-testid="binary-preview-zoom-in" onClick={() => props.onStepZoom(1)}><ZoomIn className="size-3.5" aria-hidden="true" /></button>
        </div>
        <div className="flex items-center gap-1.5">
          {dims ? <Badge tone="neutral" size="sm" className="font-mono tabular-nums" data-testid="binary-preview-image-dims">{copy.imageDimensions(dims.width, dims.height)}</Badge> : null}
          <Badge tone="neutral" size="sm" className="font-mono tabular-nums" data-testid="binary-preview-image-size">{formatFileSize(size)}</Badge>
        </div>
      </div>
      <div ref={props.scrollRef} onScroll={props.onScroll} style={CHECKERBOARD_STYLE} className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6" data-testid="binary-preview-checkerboard">
        {safeMediaUrl ? (
          <img src={safeMediaUrl} alt={path} draggable={false} data-testid="binary-preview-img" data-zoom={zoom}
            style={{ transform: `scale(${zoom / 100})`, transformOrigin: 'center center' }}
            onLoad={(e) => { if (e.currentTarget.naturalWidth > 0 && e.currentTarget.naturalHeight > 0) props.onDimensionsLoad({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight }); }}
            className="max-h-full max-w-full rounded-sm border border-border-subtle shadow-sm transition-transform duration-fast ease-out motion-reduce:transition-none" />
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-border-subtle bg-panel/90 px-5 py-6 text-center" role={blockedRemoteMedia ? 'alert' : 'note'} data-testid={blockedRemoteMedia ? 'binary-preview-blocked-remote' : 'binary-preview-image-missing'}>
            <ImageIcon className="size-6 text-fg-muted" aria-hidden="true" />
            <p className="text-ui-xs font-medium text-fg-secondary">{blockedRemoteMedia ? copy.imageBlockedRemote : copy.imageMissing}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function BinaryTableGridView(props: {
  table: ParsedDelimitedTable; testPrefix: string; visibleRowLimit: number;
  selectedRows: readonly number[]; selectedSet: ReadonlySet<number>; copy: BinaryPreviewTexts;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onScroll: (event: React.UIEvent<HTMLDivElement>) => void;
  onToggleRow: (rowIdx: number, shiftKey: boolean) => void;
  onSelectAllVisible: () => void; onClearSelection: () => void;
  onQuoteRows: () => void; onShowMore: () => void;
}): React.JSX.Element {
  const { table, testPrefix, visibleRowLimit, selectedRows, selectedSet, copy } = props;
  const visibleRows = table.rows.slice(0, visibleRowLimit);
  const remainingRows = Math.max(0, table.rows.length - visibleRows.length);
  const hasSelection = selectedRows.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid={`${testPrefix}-container`}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-sidebar/70 px-2.5 py-1.5" data-testid="binary-preview-table-toolbar">
        <div className="flex items-center gap-1.5">
          <button type="button" className={cn(ACTION_BTN_BASE, 'border border-border-subtle bg-card text-fg-secondary hover:bg-menu-hover hover:text-fg-primary')} disabled={visibleRows.length === 0} data-testid="binary-preview-csv-select-all" onClick={props.onSelectAllVisible}>
            <span>{copy.csvSelectAll}</span>
          </button>
          {hasSelection ? (
            <button type="button" className={cn(ACTION_BTN_BASE, 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary')} data-testid="binary-preview-csv-clear" onClick={props.onClearSelection}>
              <span>{copy.csvClearSelection}</span>
            </button>
          ) : null}
          <Badge tone={hasSelection ? 'info' : 'neutral'} size="sm" className="tabular-nums" data-testid="binary-preview-csv-selected-count">
            {copy.csvSelectedCount(selectedRows.length)}
          </Badge>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" disabled={!hasSelection} title={hasSelection ? copy.csvQuoteRows : copy.csvQuoteRowsEmptyTitle} aria-label={copy.csvQuoteRows} data-testid="binary-preview-quote-rows" onClick={props.onQuoteRows}
            className={cn(ACTION_BTN_BASE, hasSelection ? 'border border-border-default bg-accent text-accent-fg hover:bg-accent-hover' : 'border border-border-subtle bg-card text-fg-muted')}>
            <Quote className="size-3.5" aria-hidden="true" />
            <span>{copy.csvQuoteRows}</span>
          </button>
          <span className="shrink-0 font-mono text-ui-xs text-fg-subtle tabular-nums">{copy.capBadge}</span>
        </div>
      </div>

      {table.headers.length === 0 && table.rows.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center bg-panel px-4 py-8 text-ui-xs text-fg-muted" data-testid="binary-preview-csv-empty">{copy.csvEmpty}</div>
      ) : (
        <div ref={props.scrollRef} onScroll={props.onScroll} className="min-h-0 flex-1 overflow-auto bg-panel" data-testid="binary-preview-csv-scroll">
          <table className="w-full border-collapse text-left font-mono text-ui-xs" data-testid="binary-preview-csv-table">
            <thead className="sticky top-0 z-10 bg-card text-fg-secondary shadow-2xs">
              <tr>
                <th className="w-8 border-b border-r border-border-subtle px-2 py-1.5 text-center font-medium text-fg-subtle"><span className="sr-only">{copy.csvSelectAll}</span></th>
                <th className="w-10 border-b border-r border-border-subtle px-2 py-1.5 text-right font-medium text-fg-subtle tabular-nums">{copy.csvRowNumberHeader}</th>
                {table.headers.map((header, colIdx) => (
                  <th key={colIdx} className="max-w-56 truncate border-b border-r border-border-subtle px-2.5 py-1.5 font-semibold text-fg-primary last:border-r-0" title={header}>{header}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row, rowIdx) => {
                const isSelected = selectedSet.has(rowIdx);
                return (
                  <tr key={rowIdx} aria-selected={isSelected} data-testid={`binary-preview-csv-row-${rowIdx}`} data-selected={isSelected ? 'true' : undefined}
                    onClick={(e) => props.onToggleRow(rowIdx, e.shiftKey)}
                    className={cn('cursor-pointer transition-colors duration-fast ease-standard motion-reduce:transition-none', isSelected ? 'bg-card-selected text-fg-primary' : 'hover:bg-menu-hover text-fg-secondary')}>
                    <td className="border-b border-r border-border-subtle px-2 py-1 text-center">
                      <input type="checkbox" checked={isSelected} aria-label={`Row ${rowIdx + 1}`} data-testid={`binary-preview-csv-checkbox-${rowIdx}`}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => props.onToggleRow(rowIdx, Boolean((e.nativeEvent as MouseEvent | undefined)?.shiftKey))}
                        className="size-3.5 cursor-pointer accent-accent" />
                    </td>
                    <td className="border-b border-r border-border-subtle px-2 py-1 text-right text-fg-subtle tabular-nums">{rowIdx + 1}</td>
                    {table.headers.map((_, colIdx) => (
                      <td key={colIdx} className="max-w-64 truncate border-b border-r border-border-subtle px-2.5 py-1 last:border-r-0" title={row[colIdx] ?? ''}>{row[colIdx] ?? ''}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {remainingRows > 0 ? (
            <div className="flex justify-center border-t border-border-subtle bg-sidebar/50 p-2">
              <button type="button" className={cn(ACTION_BTN_BASE, 'border border-border-default bg-card text-fg-primary hover:bg-menu-hover')} data-testid="binary-preview-csv-show-more" onClick={props.onShowMore}>
                <span>{copy.csvShowMore(remainingRows)}</span>
              </button>
            </div>
          ) : null}
        </div>
      )}

      {table.truncatedRows ? (
        <div className="flex shrink-0 items-center gap-2 border-t border-border-subtle bg-warning-soft/50 px-2.5 py-1.5 text-ui-xs text-fg-secondary" role="note" data-testid="binary-preview-csv-truncated">
          <Info className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="truncate">{copy.csvTruncated(table.rows.length, table.totalDataRows)}</span>
        </div>
      ) : null}
    </div>
  );
}

function BinaryDocumentView(props: {
  kind: 'pdf' | 'docx' | 'xlsx'; documentMeta?: BinaryPreviewDocumentMeta;
  normalizedPages: readonly BinaryPreviewPage[]; normalizedSheets: readonly BinaryPreviewSheet[];
  activePage: number; activeSheetIdx: number; restoredReadingNotice: boolean;
  activeTable: ParsedDelimitedTable | null; currentPageEntry: BinaryPreviewPage | null;
  activeExcerptText: string; copy: BinaryPreviewTexts;
  scrollRef: React.RefObject<HTMLDivElement | null>; excerptRef: React.RefObject<HTMLDivElement | null>;
  onScroll: (event: React.UIEvent<HTMLDivElement>) => void;
  onPageChange: (page: number) => void; onSheetChange: (idx: number) => void;
  onQuoteExcerpt: () => void; tableGridSlot: React.ReactNode;
}): React.JSX.Element {
  const { kind, documentMeta, normalizedPages, normalizedSheets, activePage, activeSheetIdx, restoredReadingNotice, activeTable, currentPageEntry, activeExcerptText, copy } = props;
  const isWorkbook = kind === 'xlsx';
  const totalPages = Math.max(normalizedPages.length, documentMeta?.pageCount ?? 0, 1);
  const totalSheets = Math.max(normalizedSheets.length, documentMeta?.sheetCount ?? 0);
  const canQuoteExcerpt = activeExcerptText.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid={`binary-preview-${kind}-view`}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-sidebar/70 px-2.5 py-1.5" data-testid="binary-preview-doc-meta">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {documentMeta?.title ? <span className="max-w-48 truncate text-ui-xs font-medium text-fg-primary" title={documentMeta.title}>{documentMeta.title}</span> : null}
          <Badge tone="neutral" size="sm" className="tabular-nums" data-testid={isWorkbook ? 'binary-preview-meta-sheets' : 'binary-preview-meta-pages'}>
            {isWorkbook ? copy.docMetaSheets(totalSheets) : copy.docMetaPages(totalPages)}
          </Badge>
          {typeof documentMeta?.wordCount === 'number' && documentMeta.wordCount > 0 ? <Badge tone="neutral" size="sm" className="tabular-nums">{copy.docMetaWords(documentMeta.wordCount)}</Badge> : null}
          {documentMeta?.author ? <span className="truncate text-ui-xs text-fg-muted">{documentMeta.author}</span> : null}
          {restoredReadingNotice ? <Badge tone="info" size="sm" data-testid="binary-preview-reading-restored">{copy.docReadingRestored}</Badge> : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!isWorkbook && normalizedPages.length > 0 ? (
            <div className="inline-flex items-center gap-1" data-testid="binary-preview-page-nav">
              <button type="button" className={ICON_BTN_BASE} disabled={activePage <= 1} aria-label={copy.docPrevPage} title={copy.docPrevPage} data-testid="binary-preview-page-prev" onClick={() => props.onPageChange(activePage - 1)}>
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </button>
              <select aria-label={copy.docPageSelectAria} value={activePage} data-testid="binary-preview-page-select" onChange={(e) => props.onPageChange(Number(e.target.value))}
                className="h-6 min-h-[var(--control-h-xs)] rounded-sm border border-border-subtle bg-input px-1.5 font-mono text-ui-xs text-fg-primary tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
                {normalizedPages.map((p) => <option key={p.pageNumber} value={p.pageNumber}>{copy.docPageLabel(p.pageNumber, normalizedPages.length)}</option>)}
              </select>
              <button type="button" className={ICON_BTN_BASE} disabled={activePage >= normalizedPages.length} aria-label={copy.docNextPage} title={copy.docNextPage} data-testid="binary-preview-page-next" onClick={() => props.onPageChange(activePage + 1)}>
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}
          <button type="button" disabled={!canQuoteExcerpt} title={canQuoteExcerpt ? copy.docQuoteExcerpt : copy.docQuoteExcerptEmptyTitle} aria-label={copy.docQuoteExcerpt}
            data-testid="binary-preview-quote-excerpt" onMouseDown={(e) => e.preventDefault()} onClick={props.onQuoteExcerpt}
            className={cn(ACTION_BTN_BASE, canQuoteExcerpt ? 'border border-border-default bg-accent text-accent-fg hover:bg-accent-hover' : 'border border-border-subtle bg-card text-fg-muted')}>
            <Quote className="size-3.5" aria-hidden="true" />
            <span>{copy.docQuoteExcerpt}</span>
          </button>
        </div>
      </div>

      {isWorkbook && normalizedSheets.length > 0 ? (
        <div role="tablist" aria-label={copy.docSheetTabsAria} className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border-subtle bg-card px-2.5 py-1" data-testid="binary-preview-sheet-tabs">
          {normalizedSheets.map((sheet, idx) => (
            <button key={`${sheet.name}-${idx}`} type="button" role="tab" aria-selected={idx === activeSheetIdx} data-testid={`binary-preview-sheet-tab-${idx}`} onClick={() => props.onSheetChange(idx)}
              className={cn(ACTION_BTN_BASE, idx === activeSheetIdx ? 'bg-card-selected text-fg-primary font-semibold' : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary')}>
              <span>{sheet.name}</span>
            </button>
          ))}
        </div>
      ) : null}

      {isWorkbook && activeTable ? props.tableGridSlot : (
        <div ref={props.scrollRef} onScroll={props.onScroll} className="min-h-0 flex-1 overflow-auto bg-panel px-4 py-3" data-testid="binary-preview-doc-body">
          <div ref={props.excerptRef} className="mx-auto max-w-3xl">
            {currentPageEntry?.title ? <h3 className="mb-2 text-ui-sm font-semibold text-fg-primary">{currentPageEntry.title}</h3> : null}
            {activeExcerptText ? (
              <pre className="m-0 select-text whitespace-pre-wrap break-words font-sans text-ui-sm leading-relaxed text-fg-primary" data-testid="binary-preview-doc-text">{activeExcerptText}</pre>
            ) : (
              <p className="py-6 text-center text-ui-xs text-fg-muted" data-testid="binary-preview-doc-empty">{copy.docEmptyPreview}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function BinaryUnsupportedView({ copy, onReveal, revealReady }: { copy: BinaryPreviewTexts; onReveal?: () => void; revealReady: boolean }): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-panel px-6 py-10 text-center" role="note" data-testid="binary-preview-unsupported">
      <div className="flex size-10 items-center justify-center rounded-full border border-border-subtle bg-sidebar text-fg-muted">
        <FileText className="size-5" aria-hidden="true" />
      </div>
      <p className="text-ui-sm font-medium text-fg-primary">{copy.unsupportedTitle}</p>
      <p className="max-w-sm text-ui-xs text-fg-muted">{copy.unsupportedHint}</p>
      {onReveal && revealReady ? (
        <button type="button" className={cn(ACTION_BTN_BASE, 'mt-1 border border-border-default bg-card px-2.5 text-fg-primary hover:bg-menu-hover')} data-testid="binary-preview-unsupported-reveal" onClick={onReveal}>
          <FolderOpen className="size-3.5" aria-hidden="true" />
          <span>{copy.revealLabel}</span>
        </button>
      ) : null}
    </div>
  );
}

// ── State Hook (Reading State + Hot-Reload Preservation) ─────────────────────

function useBinaryPreviewNavigation(params: {
  sessionId: string; path: string; kind: BinaryPreviewKind;
  normalizedPages: readonly BinaryPreviewPage[]; normalizedSheets: readonly BinaryPreviewSheet[];
  imageDimensions?: { width: number; height: number };
  readingStateStorage?: ReadingStateStorageLike;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { sessionId, path, kind, normalizedPages, normalizedSheets, imageDimensions, readingStateStorage, scrollRef } = params;
  const initialSaved = useMemo(() => loadReadingState(sessionId, path, readingStateStorage), [sessionId, path, readingStateStorage]);

  const [zoom, setZoom] = useState<ZoomLevel>(() => initialSaved?.zoom ?? 100);
  const [detectedDims, setDetectedDims] = useState<{ width: number; height: number } | null>(() => imageDimensions ?? null);
  const [activePage, setActivePage] = useState<number>(() => Math.min(Math.max(1, normalizedPages.length), Math.max(1, initialSaved?.page ?? 1)));
  const [activeSheetIdx, setActiveSheetIdx] = useState<number>(() => {
    if (normalizedSheets.length === 0) return 0;
    const byName = initialSaved?.sheetName ? normalizedSheets.findIndex((s) => s.name === initialSaved.sheetName) : -1;
    return byName >= 0 ? byName : Math.min(normalizedSheets.length - 1, Math.max(0, initialSaved?.sheetIndex ?? 0));
  });
  const [restoredReadingNotice, setRestoredReadingNotice] = useState<boolean>(() =>
    Boolean(initialSaved && ((initialSaved.page && initialSaved.page > 1) || (initialSaved.sheetIndex && initialSaved.sheetIndex > 0) || (initialSaved.zoom && initialSaved.zoom !== 100))),
  );
  const lastDocIdentityRef = useRef<string>(`${sessionId}::${path}`);

  useEffect(() => {
    const identity = `${sessionId}::${path}`;
    const isFileSwitch = identity !== lastDocIdentityRef.current;
    const saved = loadReadingState(sessionId, path, readingStateStorage);
    if (isFileSwitch) {
      lastDocIdentityRef.current = identity;
      setDetectedDims(imageDimensions ?? null);
      setZoom(saved?.zoom ?? 100);
      setRestoredReadingNotice(Boolean(saved && ((saved.page && saved.page > 1) || (saved.sheetIndex && saved.sheetIndex > 0))));
    }
    if (kind === 'pdf' || kind === 'docx') {
      const clamped = Math.min(Math.max(1, normalizedPages.length), Math.max(1, saved?.page ?? (isFileSwitch ? 1 : activePage)));
      if (clamped !== activePage) setActivePage(clamped);
    } else if (kind === 'xlsx' && normalizedSheets.length > 0) {
      const byName = saved?.sheetName ? normalizedSheets.findIndex((s) => s.name === saved.sheetName) : -1;
      const targetIdx = byName >= 0 ? byName : (saved?.sheetIndex ?? (isFileSwitch ? 0 : activeSheetIdx));
      const clamped = Math.min(normalizedSheets.length - 1, Math.max(0, targetIdx));
      if (clamped !== activeSheetIdx) setActiveSheetIdx(clamped);
    }
    if (scrollRef.current) {
      if (saved?.scrollTop) scrollRef.current.scrollTop = saved.scrollTop;
      else if (isFileSwitch) scrollRef.current.scrollTop = 0;
    }
  }, [sessionId, path, kind, imageDimensions, normalizedPages.length, normalizedSheets, readingStateStorage, activePage, activeSheetIdx, scrollRef]);

  useEffect(() => { if (imageDimensions) setDetectedDims(imageDimensions); }, [imageDimensions]);

  const persistReadingState = useCallback((patch: Partial<Omit<BinaryPreviewReadingState, 'updatedAt'>>) => {
    const prev = loadReadingState(sessionId, path, readingStateStorage) ?? { updatedAt: Date.now() };
    saveReadingState(sessionId, path, { ...prev, ...patch }, readingStateStorage);
  }, [sessionId, path, readingStateStorage]);

  const handleZoomChange = useCallback((nextZoom: ZoomLevel) => { setZoom(nextZoom); persistReadingState({ zoom: nextZoom }); }, [persistReadingState]);
  const handleStepZoom = useCallback((dir: -1 | 1) => {
    const idx = BINARY_PREVIEW_ZOOM_LEVELS.indexOf(zoom);
    handleZoomChange(BINARY_PREVIEW_ZOOM_LEVELS[Math.min(BINARY_PREVIEW_ZOOM_LEVELS.length - 1, Math.max(0, (idx === -1 ? 1 : idx) + dir))]);
  }, [zoom, handleZoomChange]);
  const handlePageChange = useCallback((nextPage: number) => {
    const clamped = Math.min(Math.max(1, normalizedPages.length), Math.max(1, Math.floor(nextPage)));
    setActivePage(clamped);
    setRestoredReadingNotice(false);
    persistReadingState({ page: clamped, scrollTop: 0 });
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [normalizedPages.length, persistReadingState, scrollRef]);
  const handleSheetChange = useCallback((nextIdx: number) => {
    if (normalizedSheets.length === 0) return;
    const clamped = Math.min(normalizedSheets.length - 1, Math.max(0, nextIdx));
    setActiveSheetIdx(clamped);
    setRestoredReadingNotice(false);
    persistReadingState({ sheetIndex: clamped, sheetName: normalizedSheets[clamped]?.name, scrollTop: 0 });
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [normalizedSheets, persistReadingState, scrollRef]);
  const handleScrollPersist = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    persistReadingState({ scrollTop: Math.max(0, Math.floor(e.currentTarget.scrollTop)) });
  }, [persistReadingState]);

  return {
    zoom, detectedDims, setDetectedDims, activePage, activeSheetIdx, restoredReadingNotice,
    handleZoomChange, handleStepZoom, handlePageChange, handleSheetChange, handleScrollPersist,
  };
}

// ── Main Component ───────────────────────────────────────────────────────────

export function BinaryPreviewPane({
  path, size, sessionId = '', kind: kindOverride, mimeType, mediaUrl, imageDimensions,
  content = '', pages, sheets, documentMeta, readingStateStorage, onQuoteToAgent,
  onReveal, revealReady = true, onClose, locale, className,
}: BinaryPreviewPaneProps): React.JSX.Element {
  const resolvedLocale: PreviewLocale = locale ?? getRendererLocale();
  const copy = BINARY_PREVIEW_TEXTS[resolvedLocale];
  const kind = useMemo<BinaryPreviewKind>(() => kindOverride ?? detectBinaryPreviewKind(path, mimeType ?? documentMeta?.mimeType), [kindOverride, path, mimeType, documentMeta?.mimeType]);
  const badgeText = useMemo(() => formatBadgeLabel(kind, path), [kind, path]);
  const normalizedPages = useMemo(() => (kind === 'pdf' || kind === 'docx' ? normalizePages(pages, content) : []), [kind, pages, content]);
  const normalizedSheets = useMemo(() => (kind === 'xlsx' ? normalizeSheets(sheets, content) : []), [kind, sheets, content]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const excerptRef = useRef<HTMLDivElement | null>(null);
  const nav = useBinaryPreviewNavigation({ sessionId, path, kind, normalizedPages, normalizedSheets, imageDimensions, readingStateStorage, scrollRef });

  const parsedCsv = useMemo<ParsedDelimitedTable | null>(
    () => (kind === 'csv' || kind === 'tsv' ? parseDelimitedTable(content, { delimiter: kind === 'tsv' ? '\t' : ',', maxRows: CSV_PREVIEW_MAX_ROWS, maxCols: CSV_PREVIEW_MAX_COLS }) : null),
    [kind, content],
  );
  const activeSheet = kind === 'xlsx' ? (normalizedSheets[nav.activeSheetIdx] ?? normalizedSheets[0]) : null;
  const activeTable = useMemo<ParsedDelimitedTable | null>(() => {
    if (parsedCsv) return parsedCsv;
    if (kind === 'xlsx' && activeSheet && Array.isArray(activeSheet.rows) && activeSheet.rows.length > 0) {
      const headers = Array.isArray(activeSheet.headers) && activeSheet.headers.length > 0
        ? [...activeSheet.headers]
        : activeSheet.rows[0].map((_: string, idx: number) => `Col ${idx + 1}`);
      const cappedRows = activeSheet.rows.slice(0, CSV_PREVIEW_MAX_ROWS).map((r) => [...r]);
      const totalDataRows = typeof activeSheet.totalRows === 'number' ? Math.max(activeSheet.totalRows, cappedRows.length) : activeSheet.rows.length;
      return { headers, rows: cappedRows, totalDataRows, truncatedRows: totalDataRows > cappedRows.length, truncatedCols: false, delimiter: ',' };
    }
    return null;
  }, [parsedCsv, kind, activeSheet]);

  const [visibleRowLimit, setVisibleRowLimit] = useState<number>(CSV_INITIAL_VISIBLE_ROWS);
  const [selectedRows, setSelectedRows] = useState<number[]>([]);
  const [sentFeedback, setSentFeedback] = useState<{ chipLabel: string; redactionCount: number } | null>(null);
  const lastClickedRowRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current); feedbackTimerRef.current = null; };
  }, []);
  useEffect(() => { setSelectedRows([]); lastClickedRowRef.current = null; setVisibleRowLimit(CSV_INITIAL_VISIBLE_ROWS); }, [sessionId, path, kind, nav.activeSheetIdx]);

  const dispatchQuote = useCallback((payload: BinaryPreviewAgentPayload | null) => {
    if (!payload) return;
    if (typeof onQuoteToAgent === 'function') onQuoteToAgent(payload);
    else requestWorkbenchPrefill({ prompt: payload.promptText, source: payload.kind });
    setSentFeedback({ chipLabel: payload.chipLabel, redactionCount: payload.redactionCount });
    if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => { feedbackTimerRef.current = null; if (mountedRef.current) setSentFeedback(null); }, 1800);
  }, [onQuoteToAgent]);

  const selectedSet = useMemo(() => new Set(selectedRows), [selectedRows]);
  const toggleRowSelection = useCallback((rowIdx: number, shiftKey: boolean) => {
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedRowRef.current !== null) {
        for (let i = Math.min(lastClickedRowRef.current, rowIdx); i <= Math.max(lastClickedRowRef.current, rowIdx); i += 1) next.add(i);
      } else if (next.has(rowIdx)) next.delete(rowIdx);
      else next.add(rowIdx);
      lastClickedRowRef.current = rowIdx;
      return [...next].sort((a, b) => a - b);
    });
  }, []);

  const handleSelectAllVisible = useCallback(() => {
    if (!activeTable) return;
    setSelectedRows(Array.from({ length: Math.min(activeTable.rows.length, visibleRowLimit) }, (_, i) => i));
  }, [activeTable, visibleRowLimit]);
  const handleClearSelection = useCallback(() => { setSelectedRows([]); lastClickedRowRef.current = null; }, []);
  const handleQuoteRows = useCallback(() => {
    if (!activeTable || selectedRows.length === 0) return;
    dispatchQuote(formatCsvRowsForAgentPrompt({ path, headers: activeTable.headers, rows: activeTable.rows, selectedRowIndices: selectedRows, sheetName: activeSheet?.name, locale: resolvedLocale }));
  }, [activeTable, selectedRows, path, activeSheet?.name, resolvedLocale, dispatchQuote]);

  const currentPageEntry = kind === 'pdf' || kind === 'docx' ? (normalizedPages[nav.activePage - 1] ?? normalizedPages[0] ?? { pageNumber: 1, text: '' }) : null;
  const activeExcerptText = useMemo(() => {
    if (currentPageEntry) return currentPageEntry.text.trim();
    if (activeSheet?.text?.trim()) return activeSheet.text.trim();
    return activeTable ? [activeTable.headers.join('\t'), ...activeTable.rows.slice(0, 25).map((r) => r.join('\t'))].join('\n').trim() : '';
  }, [currentPageEntry, activeSheet, activeTable]);

  const handleQuoteExcerpt = useCallback(() => {
    const sourceText = readSelectionInsideContainer(excerptRef.current) || activeExcerptText;
    if (!sourceText) return;
    dispatchQuote(formatDocumentExcerptForAgentPrompt({
      path, kind, excerpt: sourceText, page: currentPageEntry?.pageNumber,
      totalPages: normalizedPages.length || documentMeta?.pageCount, sheetName: activeSheet?.name, locale: resolvedLocale,
    }));
  }, [activeExcerptText, path, kind, currentPageEntry?.pageNumber, normalizedPages.length, documentMeta?.pageCount, activeSheet?.name, resolvedLocale, dispatchQuote]);

  const headerIcon = kind === 'image' ? <ImageIcon className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
    : kind === 'csv' || kind === 'tsv' ? <Table2 className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
      : kind === 'xlsx' ? <FileSpreadsheet className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        : <FileText className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
  const safeMediaUrl = mediaUrl && isSafeLocalMediaUrl(mediaUrl) ? mediaUrl.trim() : null;
  const blockedRemoteMedia = Boolean(mediaUrl && mediaUrl.trim().length > 0 && !safeMediaUrl);

  const tableGridNode = activeTable ? (
    <BinaryTableGridView
      table={activeTable} testPrefix={kind === 'xlsx' ? 'binary-preview-xlsx-grid' : 'binary-preview-csv'}
      visibleRowLimit={visibleRowLimit} selectedRows={selectedRows} selectedSet={selectedSet} copy={copy}
      scrollRef={scrollRef} onScroll={nav.handleScrollPersist} onToggleRow={toggleRowSelection}
      onSelectAllVisible={handleSelectAllVisible} onClearSelection={handleClearSelection}
      onQuoteRows={handleQuoteRows} onShowMore={() => setVisibleRowLimit((prev) => prev + CSV_VISIBLE_ROW_STEP)}
    />
  ) : null;

  return (
    <section aria-label={copy.regionAria} data-testid="binary-preview-pane" data-path={path} data-kind={kind}
      className={cn('flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border-subtle bg-panel text-fg-primary', className)}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-card px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          {headerIcon}
          <span className="min-w-0 truncate font-mono text-ui-sm font-medium text-fg-primary" title={path} data-testid="binary-preview-path">{path}</span>
          <span className="shrink-0 rounded-full border border-border-subtle bg-sidebar px-1.5 py-0.5 font-mono text-ui-xs font-medium uppercase tracking-wide text-fg-muted" data-testid="binary-preview-kind-badge">{badgeText}</span>
          <span className="shrink-0 text-ui-xs text-fg-subtle tabular-nums" data-testid="binary-preview-size">{formatFileSize(size)}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Badge tone="neutral" size="sm" data-testid="binary-preview-offline-badge">
            <ShieldCheck className="mr-0.5 size-3" aria-hidden="true" />
            <span>{copy.offlineBadge}</span>
          </Badge>
          {onReveal ? <button type="button" className={ICON_BTN_BASE} disabled={!revealReady} title={copy.revealLabel} aria-label={copy.revealLabel} data-testid="binary-preview-reveal" onClick={onReveal}><FolderOpen className="size-3.5" aria-hidden="true" /></button> : null}
          {onClose ? <button type="button" className={ICON_BTN_BASE} title={copy.closeLabel} aria-label={copy.closeLabel} data-testid="binary-preview-close" onClick={onClose}><X className="size-3.5" aria-hidden="true" /></button> : null}
        </div>
      </div>

      {sentFeedback ? (
        <div role="status" aria-live="polite" data-testid="binary-preview-sent-feedback" className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-success-soft/60 px-2.5 py-1 text-ui-xs text-success">
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium">
            <Check className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{copy.sentFeedback(sentFeedback.chipLabel)}</span>
          </span>
          {sentFeedback.redactionCount > 0 ? <Badge tone="warning" size="sm" data-testid="binary-preview-redacted-badge">{copy.redactedBadge(sentFeedback.redactionCount)}</Badge> : null}
        </div>
      ) : null}

      {kind === 'image' ? (
        <BinaryImageView path={path} size={size} zoom={nav.zoom} dims={nav.detectedDims ?? imageDimensions ?? null}
          safeMediaUrl={safeMediaUrl} blockedRemoteMedia={blockedRemoteMedia} copy={copy} scrollRef={scrollRef}
          onScroll={nav.handleScrollPersist} onZoomChange={nav.handleZoomChange} onStepZoom={nav.handleStepZoom} onDimensionsLoad={nav.setDetectedDims} />
      ) : kind === 'csv' || kind === 'tsv' ? (
        tableGridNode ?? <BinaryUnsupportedView copy={copy} onReveal={onReveal} revealReady={revealReady} />
      ) : kind === 'pdf' || kind === 'docx' || kind === 'xlsx' ? (
        <BinaryDocumentView kind={kind} documentMeta={documentMeta} normalizedPages={normalizedPages} normalizedSheets={normalizedSheets}
          activePage={nav.activePage} activeSheetIdx={nav.activeSheetIdx} restoredReadingNotice={nav.restoredReadingNotice}
          activeTable={activeTable} currentPageEntry={currentPageEntry} activeExcerptText={activeExcerptText} copy={copy}
          scrollRef={scrollRef} excerptRef={excerptRef} onScroll={nav.handleScrollPersist} onPageChange={nav.handlePageChange}
          onSheetChange={nav.handleSheetChange} onQuoteExcerpt={handleQuoteExcerpt} tableGridSlot={tableGridNode} />
      ) : (
        <BinaryUnsupportedView copy={copy} onReveal={onReveal} revealReady={revealReady} />
      )}
    </section>
  );
}

export default BinaryPreviewPane;
