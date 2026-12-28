// ALLOW: Wave 44–58 功能与测试集中本文件（InlineMarkdownTableExportImpl@L534 函数体 399 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 56 FE-10 — InlineMarkdownTableExport (R7/R8 #7).
 *
 * Zero-dependency Markdown table utility wrapper:
 * - Wraps any rendered Markdown `<table>` (`children`) with a sleek hover /
 *   focus-visible floating action toolbar:
 *   1. Copy CSV (RFC-4180 escaped, honest `copyText` clipboard feedback)
 *   2. Download CSV (`.csv` Blob with UTF-8 BOM `\uFEFF` for Excel CJK compatibility)
 *   3. Copy Markdown (clean GFM pipe table preserving column alignments)
 *   4. Toggle Sort / Search Filter (pure DOM-safe parsed preview or client-side
 *      sortable/filterable table using `headers`/`rows` props)
 * - Exports pure testable utilities: `extractTableDataFromElement`,
 *   `serializeRowsToCsv`, `serializeRowsToMarkdown`, `sortTableRows`, `filterTableRows`.
 */
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  CheckOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  FileMarkdownOutlined,
  FilterOutlined,
  SearchOutlined,
  SortAscendingOutlined,
  SortDescendingOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import './workbench-power-wave56.css';

export type TableColumnAlign = 'left' | 'center' | 'right' | null;
export type TableSortDirection = 'asc' | 'desc';

export interface ExtractedTableData {
  headers: string[];
  rows: string[][];
  alignments: TableColumnAlign[];
}

export interface TableSortState {
  columnIndex: number;
  direction: TableSortDirection;
}

export interface SerializeCsvOptions {
  /** Prepend UTF-8 BOM (`\uFEFF`) so Excel renders CJK characters cleanly. Defaults to `false`. */
  includeBom?: boolean;
  /** Row terminator. Defaults to RFC-4180 `'\r\n'`. */
  lineEnding?: '\r\n' | '\n';
}

export interface InlineMarkdownTableExportProps {
  /** Rendered Markdown `<table>` (or container wrapping a `<table>`). */
  children?: ReactNode;
  /** Optional structured headers (e.g. `block.rawHeaders` from `MarkdownView`). */
  headers?: readonly string[];
  /** Optional structured body rows (e.g. `block.rawRows` from `MarkdownView`). */
  rows?: readonly (readonly string[])[];
  /** Optional column alignments (`block.aligns` from `MarkdownView`). */
  alignments?: readonly TableColumnAlign[];
  /** Download filename stem (defaults to `'markdown-table'`). */
  fileName?: string;
  /** Pin the floating toolbar visible at all times instead of hover/focus reveal. */
  alwaysShowToolbar?: boolean;
  /**
   * Embedded inside an outer card (e.g. MarkdownView GfmTableCard): omits duplicate
   * card border/margin and docks the toolbar statically above the table without overlapping `<th>`.
   */
  embedded?: boolean;
  /** Optional leading content rendered on the left side of a docked toolbar (e.g. row/col summary). */
  headerLeading?: ReactNode;
  /** Optional extra action controls rendered before Copy CSV inside the toolbar. */
  extraToolbarActions?: ReactNode;
  /** Override `data-testid` for the Copy CSV button (defaults to `'inline-table-copy-csv'`). */
  copyCsvTestId?: string;
  /** Line ending for clipboard Copy CSV (`'\r\n'` by default, or `'\n'` for MarkdownView parity). */
  csvLineEnding?: '\r\n' | '\n';
  /** Optional custom clipboard writer (defaults to `copyText` from `utils/clipboard`). */
  copyFn?: (text: string) => Promise<boolean>;
  /** Optional notification callback invoked after export attempts. */
  onExport?: (
    action: 'copy-csv' | 'download-csv' | 'copy-markdown',
    ok: boolean,
  ) => void;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  className?: string;
  style?: CSSProperties;
}

type ExportActionKey = 'copy-csv' | 'download-csv' | 'copy-markdown';

interface ActionFeedback {
  action: ExportActionKey;
  status: 'ok' | 'error';
}

interface TableExportCopy {
  toolbarAria: string;
  copyCsv: string;
  copiedCsv: string;
  downloadCsv: string;
  downloadedCsv: string;
  copyMarkdown: string;
  copiedMarkdown: string;
  copyFailed: string;
  toggleSortFilter: string;
  closeSortFilter: string;
  searchPlaceholder: string;
  searchAria: string;
  clearSearch: string;
  sortByColumn: (col: string) => string;
  rowSummary: (shown: number, total: number, cols: number) => string;
  emptyFilterResult: string;
  emptyTable: string;
}

const EN_COPY: TableExportCopy = {
  toolbarAria: 'Table export and filter actions',
  copyCsv: 'Copy CSV',
  copiedCsv: 'Copied CSV',
  downloadCsv: 'Download CSV',
  downloadedCsv: 'Downloaded',
  copyMarkdown: 'Copy Markdown',
  copiedMarkdown: 'Copied MD',
  copyFailed: 'Copy failed',
  toggleSortFilter: 'Sort / Filter',
  closeSortFilter: 'Done',
  searchPlaceholder: 'Filter table rows...',
  searchAria: 'Filter table rows',
  clearSearch: 'Clear filter',
  sortByColumn: (col) => `Sort by ${col}`,
  rowSummary: (shown, total, cols) =>
    shown === total
      ? `${total} ${total === 1 ? 'row' : 'rows'} · ${cols} ${cols === 1 ? 'col' : 'cols'}`
      : `${shown} / ${total} rows · ${cols} cols`,
  emptyFilterResult: 'No rows match the current filter.',
  emptyTable: 'No tabular data available.',
};

const ZH_COPY: TableExportCopy = {
  toolbarAria: '表格导出与筛选操作',
  copyCsv: '复制 CSV',
  copiedCsv: '已复制 CSV',
  downloadCsv: '下载 CSV',
  downloadedCsv: '已下载',
  copyMarkdown: '复制 Markdown',
  copiedMarkdown: '已复制 MD',
  copyFailed: '复制失败',
  toggleSortFilter: '排序 / 筛选',
  closeSortFilter: '完成',
  searchPlaceholder: '搜索筛选表格行...',
  searchAria: '搜索筛选表格行',
  clearSearch: '清空筛选',
  sortByColumn: (col) => `按 ${col} 排序`,
  rowSummary: (shown, total, cols) =>
    shown === total
      ? `${total} 行 · ${cols} 列`
      : `${shown} / ${total} 行 · ${cols} 列`,
  emptyFilterResult: '没有匹配当前筛选条件的行。',
  emptyTable: '暂无可导出的表格数据。',
};

const FEEDBACK_RESET_MS = 1_800;

function normalizeCellText(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();
}

function normalizeAlign(raw: string | null | undefined): TableColumnAlign {
  const lowered = (raw ?? '').trim().toLowerCase();
  if (lowered === 'left' || lowered === 'center' || lowered === 'right') {
    return lowered;
  }
  return null;
}

function sanitizeDownloadFileName(stem?: string): string {
  const base = (stem ?? 'markdown-table')
    .replace(/\.csv$/i, '')
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${base || 'markdown-table'}.csv`;
}

/**
 * Pure DOM-safe table extractor: reads headers, body rows, and column alignments
 * from a rendered `<table>` or wrapper element without mutating the DOM.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function extractTableDataFromElement(
  root: HTMLElement | null | undefined,
): ExtractedTableData {
  if (!root) {
    return { headers: [], rows: [], alignments: [] };
  }

  const table =
    root.tagName === 'TABLE'
      ? (root as HTMLTableElement)
      : (root.querySelector('table') as HTMLTableElement | null);
  if (!table) {
    return { headers: [], rows: [], alignments: [] };
  }

  const headers: string[] = [];
  const alignments: TableColumnAlign[] = [];
  const rows: string[][] = [];

  const theadRows = Array.from(table.querySelectorAll('thead tr'));
  const tbodyRows = Array.from(table.querySelectorAll('tbody tr'));

  let headerRowEl: Element | null = null;
  let bodyRowEls: Element[] = [];

  if (theadRows.length > 0) {
    headerRowEl = theadRows[theadRows.length - 1];
    bodyRowEls = tbodyRows;
  } else {
    const allRows = Array.from(table.querySelectorAll('tr'));
    if (allRows.length > 0) {
      const firstRow = allRows[0];
      const hasTh = firstRow.querySelectorAll('th').length > 0;
      if (hasTh || allRows.length > 1) {
        headerRowEl = firstRow;
        bodyRowEls = allRows.slice(1);
      } else {
        bodyRowEls = allRows;
      }
    }
  }

  if (headerRowEl) {
    const cells = Array.from(headerRowEl.querySelectorAll('th, td'));
    for (const cell of cells) {
      headers.push(normalizeCellText(cell.textContent));
      const htmlCell = cell as HTMLElement;
      alignments.push(
        normalizeAlign(htmlCell.style?.textAlign || cell.getAttribute('align')),
      );
    }
  }

  for (const rowEl of bodyRowEls) {
    const cells = Array.from(rowEl.querySelectorAll('td, th')).map((cell) =>
      normalizeCellText(cell.textContent),
    );
    if (headers.length > 0 && cells.length < headers.length) {
      while (cells.length < headers.length) cells.push('');
    }
    rows.push(cells);
  }

  return { headers, rows, alignments };
}

function escapeCsvCell(value: string): string {
  const text = value ?? '';
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Pure RFC-4180 CSV serializer with optional UTF-8 BOM (`\uFEFF`) for Excel
 * CJK compatibility.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function serializeRowsToCsv(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  options?: SerializeCsvOptions,
): string {
  const lineEnding = options?.lineEnding ?? '\r\n';
  const includeBom = options?.includeBom ?? false;

  const lines: string[] = [];
  if (headers.length > 0) {
    lines.push(headers.map(escapeCsvCell).join(','));
  }
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }

  const body = lines.join(lineEnding);
  return includeBom ? `\uFEFF${body}` : body;
}

function escapeMarkdownCell(value: string): string {
  return (value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function alignmentSeparatorCell(align: TableColumnAlign | undefined): string {
  switch (align) {
    case 'left':
      return ':---';
    case 'center':
      return ':---:';
    case 'right':
      return '---:';
    default:
      return '---';
  }
}

/**
 * Pure GFM Markdown pipe-table serializer preserving optional column alignments.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function serializeRowsToMarkdown(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  alignments?: readonly TableColumnAlign[],
): string {
  let colCount = headers.length;
  for (const row of rows) {
    if (row.length > colCount) colCount = row.length;
  }
  if (colCount === 0) return '';

  const padRow = (cells: readonly string[]): string => {
    const out: string[] = [];
    for (let i = 0; i < colCount; i += 1) {
      out.push(escapeMarkdownCell(cells[i] ?? ''));
    }
    return `| ${out.join(' | ')} |`;
  };

  const sepCells: string[] = [];
  for (let i = 0; i < colCount; i += 1) {
    sepCells.push(alignmentSeparatorCell(alignments?.[i]));
  }

  const headerCells =
    headers.length > 0
      ? headers
      : Array.from({ length: colCount }, (_, i) => `Col ${i + 1}`);

  const lines = [
    padRow(headerCells),
    `| ${sepCells.join(' | ')} |`,
    ...rows.map((row) => padRow(row)),
  ];
  return lines.join('\n');
}

type NumericUnitGroup = 'plain' | 'currency' | 'percent' | 'duration' | 'bytes';

interface ParsedNumericCell {
  value: number;
  group: NumericUnitGroup;
}

const PLAIN_NUMBER_RE = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const CURRENCY_NUMBER_RE = /^([+-]?)\s*[$€£¥]\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const PERCENT_NUMBER_RE = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*%$/;
const DURATION_NUMBER_RE =
  /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(ms|s|m|h)$/i;
const BYTES_NUMBER_RE =
  /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(b|kb|mb|gb|tb)$/i;

const DURATION_MULT: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

const BYTES_MULT: Record<string, number> = {
  b: 1,
  kb: 1_024,
  mb: 1_024 * 1_024,
  gb: 1_024 * 1_024 * 1_024,
  tb: 1_024 * 1_024 * 1_024 * 1_024,
};

function parseNumericCellValue(raw: string): ParsedNumericCell | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (PLAIN_NUMBER_RE.test(trimmed)) {
    const num = Number(trimmed.replace(/,/g, ''));
    return Number.isFinite(num) ? { value: num, group: 'plain' } : null;
  }

  const currencyMatch = CURRENCY_NUMBER_RE.exec(trimmed);
  if (currencyMatch) {
    const sign = currencyMatch[1] === '-' ? -1 : 1;
    const numStr = trimmed
      .replace(/^[+-]?\s*[$€£¥]\s*/, '')
      .replace(/,/g, '');
    const num = Number(numStr) * sign;
    return Number.isFinite(num) ? { value: num, group: 'currency' } : null;
  }

  const pctMatch = PERCENT_NUMBER_RE.exec(trimmed);
  if (pctMatch) {
    const num = Number(pctMatch[1].replace(/,/g, ''));
    return Number.isFinite(num) ? { value: num, group: 'percent' } : null;
  }

  const durMatch = DURATION_NUMBER_RE.exec(trimmed);
  if (durMatch) {
    const base = Number(durMatch[1].replace(/,/g, ''));
    const mult = DURATION_MULT[durMatch[2].toLowerCase()];
    if (Number.isFinite(base) && mult) {
      return { value: base * mult, group: 'duration' };
    }
  }

  const bytesMatch = BYTES_NUMBER_RE.exec(trimmed);
  if (bytesMatch) {
    const base = Number(bytesMatch[1].replace(/,/g, ''));
    const mult = BYTES_MULT[bytesMatch[2].toLowerCase()];
    if (Number.isFinite(base) && mult) {
      return { value: base * mult, group: 'bytes' };
    }
  }

  return null;
}

function isEmptySortCell(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length === 0 ||
    trimmed === '-' ||
    trimmed === '—' ||
    trimmed.toLowerCase() === 'n/a'
  );
}

/**
 * Pure stable client-side row sorter with numeric/currency/percentage/duration/
 * byte-unit awareness and locale-aware string fallback. Empty cells always sort last.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function sortTableRows(
  rows: readonly (readonly string[])[],
  columnIndex: number,
  direction: TableSortDirection = 'asc',
): string[][] {
  if (columnIndex < 0 || rows.length === 0) {
    return rows.map((row) => [...row]);
  }

  const factor = direction === 'desc' ? -1 : 1;
  const indexed = rows.map((row, index) => ({
    row: [...row],
    index,
    cell: row[columnIndex] ?? '',
  }));

  indexed.sort((a, b) => {
    const aEmpty = isEmptySortCell(a.cell);
    const bEmpty = isEmptySortCell(b.cell);
    if (aEmpty && bEmpty) return a.index - b.index;
    if (aEmpty) return 1;
    if (bEmpty) return -1;

    const aNum = parseNumericCellValue(a.cell);
    const bNum = parseNumericCellValue(b.cell);
    if (
      aNum &&
      bNum &&
      (aNum.group === bNum.group ||
        aNum.group === 'plain' ||
        bNum.group === 'plain')
    ) {
      if (aNum.value !== bNum.value) {
        return (aNum.value - bNum.value) * factor;
      }
      return a.index - b.index;
    }

    const cmp = a.cell.localeCompare(b.cell, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
    if (cmp !== 0) return cmp * factor;
    return a.index - b.index;
  });

  return indexed.map((entry) => entry.row);
}

/** Pure case-insensitive row search filter matching across all cells. */
// eslint-disable-next-line react-refresh/only-export-components
export function filterTableRows(
  rows: readonly (readonly string[])[],
  query: string,
): string[][] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return rows.map((row) => [...row]);
  return rows
    .filter((row) =>
      row.some((cell) => (cell ?? '').toLowerCase().includes(normalized)),
    )
    .map((row) => [...row]);
}

function InlineMarkdownTableExportImpl({
  children,
  headers: propHeaders,
  rows: propRows,
  alignments: propAlignments,
  fileName = 'markdown-table',
  alwaysShowToolbar = false,
  embedded = false,
  headerLeading,
  extraToolbarActions,
  copyCsvTestId = 'inline-table-copy-csv',
  csvLineEnding = '\r\n',
  copyFn = copyText,
  onExport,
  locale,
  className,
  style,
}: InlineMarkdownTableExportProps) {
  const { i18n } = useTranslation();
  const isZh = useMemo(() => {
    if (locale) return locale === 'zh';
    const lang = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase();
    return lang.startsWith('zh');
  }, [locale, i18n.resolvedLanguage, i18n.language]);
  const copy = isZh ? ZH_COPY : EN_COPY;

  const sourceContainerRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const [interactiveOpen, setInteractiveOpen] = useState(false);
  const [domSnapshot, setDomSnapshot] = useState<ExtractedTableData | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<TableSortState | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);

  const hasExplicitData = Boolean(propHeaders && propRows);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const flashFeedback = useCallback((action: ExportActionKey, ok: boolean) => {
    setFeedback({ action, status: ok ? 'ok' : 'error' });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, FEEDBACK_RESET_MS);
  }, []);

  const baseTableData = useMemo<ExtractedTableData>(() => {
    if (hasExplicitData) {
      return {
        headers: [...(propHeaders ?? [])],
        rows: (propRows ?? []).map((row) => [...row]),
        alignments: [...(propAlignments ?? [])],
      };
    }
    return domSnapshot ?? { headers: [], rows: [], alignments: [] };
  }, [hasExplicitData, propHeaders, propRows, propAlignments, domSnapshot]);

  const displayedRows = useMemo(() => {
    const filtered = filterTableRows(baseTableData.rows, searchQuery);
    if (!sortState) return filtered;
    return sortTableRows(filtered, sortState.columnIndex, sortState.direction);
  }, [baseTableData.rows, searchQuery, sortState]);

  /** Resolve current exportable dataset (filtered/sorted when interactive, or live DOM extraction). */
  const resolveExportData = useCallback((): ExtractedTableData => {
    if (interactiveOpen) {
      return {
        headers: baseTableData.headers,
        rows: displayedRows,
        alignments: baseTableData.alignments,
      };
    }
    if (hasExplicitData) {
      return {
        headers: [...(propHeaders ?? [])],
        rows: (propRows ?? []).map((row) => [...row]),
        alignments: [...(propAlignments ?? [])],
      };
    }
    return extractTableDataFromElement(sourceContainerRef.current);
  }, [
    interactiveOpen,
    baseTableData,
    displayedRows,
    hasExplicitData,
    propHeaders,
    propRows,
    propAlignments,
  ]);

  const handleCopyCsv = useCallback(async () => {
    const data = resolveExportData();
    const csv = serializeRowsToCsv(data.headers, data.rows, {
      includeBom: false,
      lineEnding: csvLineEnding,
    });
    const ok = await copyFn(csv);
    flashFeedback('copy-csv', ok);
    onExport?.('copy-csv', ok);
  }, [resolveExportData, csvLineEnding, copyFn, flashFeedback, onExport]);

  const handleDownloadCsv = useCallback(() => {
    const data = resolveExportData();
    const csvWithBom = serializeRowsToCsv(data.headers, data.rows, {
      includeBom: true,
    });
    let ok: boolean;
    try {
      const blob = new Blob([csvWithBom], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = sanitizeDownloadFileName(fileName);
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      ok = true;
    } catch {
      ok = false;
    }
    flashFeedback('download-csv', ok);
    onExport?.('download-csv', ok);
  }, [resolveExportData, fileName, flashFeedback, onExport]);

  const handleCopyMarkdown = useCallback(async () => {
    const data = resolveExportData();
    const markdown = serializeRowsToMarkdown(
      data.headers,
      data.rows,
      data.alignments,
    );
    const ok = await copyFn(markdown);
    flashFeedback('copy-markdown', ok);
    onExport?.('copy-markdown', ok);
  }, [resolveExportData, copyFn, flashFeedback, onExport]);

  const handleToggleInteractive = useCallback(() => {
    const next = !interactiveOpen;
    if (next && !hasExplicitData) {
      setDomSnapshot(extractTableDataFromElement(sourceContainerRef.current));
    }
    if (!next) {
      setSearchQuery('');
      setSortState(null);
    }
    setInteractiveOpen(next);
  }, [interactiveOpen, hasExplicitData]);

  const handleCycleSort = useCallback((columnIndex: number) => {
    setSortState((prev) => {
      if (!prev || prev.columnIndex !== columnIndex) {
        return { columnIndex, direction: 'asc' };
      }
      if (prev.direction === 'asc') {
        return { columnIndex, direction: 'desc' };
      }
      return null;
    });
  }, []);

  const copyCsvStatus = feedback?.action === 'copy-csv' ? feedback.status : undefined;
  const downloadCsvStatus =
    feedback?.action === 'download-csv' ? feedback.status : undefined;
  const copyMdStatus =
    feedback?.action === 'copy-markdown' ? feedback.status : undefined;

  return (
    <div
      data-testid="inline-markdown-table-export"
      data-embedded={embedded ? 'true' : undefined}
      data-toolbar-pinned={alwaysShowToolbar || embedded ? 'true' : undefined}
      data-interactive={interactiveOpen ? 'true' : undefined}
      className={[
        'acf-w56-table-wrap',
        embedded ? 'acf-w56-table-wrap--embedded' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
    >
      <div
        role="toolbar"
        aria-label={copy.toolbarAria}
        data-testid="inline-table-toolbar"
        className="acf-w56-table-toolbar"
      >
        {headerLeading ? (
          <div className="acf-w56-table-toolbar-lead">{headerLeading}</div>
        ) : null}
        <div className="acf-w56-table-toolbar-actions">
          {extraToolbarActions}
          <button
            type="button"
            className="acf-w56-table-btn"
            data-testid={copyCsvTestId}
            data-status={copyCsvStatus}
            onClick={() => void handleCopyCsv()}
          >
            {copyCsvStatus === 'ok' ? (
              <CheckOutlined aria-hidden />
            ) : (
              <CopyOutlined aria-hidden />
            )}
            <span>
              {copyCsvStatus === 'ok'
                ? copy.copiedCsv
                : copyCsvStatus === 'error'
                  ? copy.copyFailed
                  : copy.copyCsv}
            </span>
          </button>

          <button
            type="button"
            className="acf-w56-table-btn"
            data-testid="inline-table-download-csv"
            data-status={downloadCsvStatus}
            onClick={handleDownloadCsv}
          >
            {downloadCsvStatus === 'ok' ? (
              <CheckOutlined aria-hidden />
            ) : (
              <DownloadOutlined aria-hidden />
            )}
            <span>
              {downloadCsvStatus === 'ok' ? copy.downloadedCsv : copy.downloadCsv}
            </span>
          </button>

          <button
            type="button"
            className="acf-w56-table-btn"
            data-testid="inline-table-copy-md"
            data-status={copyMdStatus}
            onClick={() => void handleCopyMarkdown()}
          >
            {copyMdStatus === 'ok' ? (
              <CheckOutlined aria-hidden />
            ) : (
              <FileMarkdownOutlined aria-hidden />
            )}
            <span>
              {copyMdStatus === 'ok'
                ? copy.copiedMarkdown
                : copyMdStatus === 'error'
                  ? copy.copyFailed
                  : copy.copyMarkdown}
            </span>
          </button>

          <button
            type="button"
            className="acf-w56-table-btn"
            aria-pressed={interactiveOpen}
            data-active={interactiveOpen ? 'true' : undefined}
            data-testid="inline-table-toggle-interactive"
            onClick={handleToggleInteractive}
          >
            <FilterOutlined aria-hidden />
            <span>{interactiveOpen ? copy.closeSortFilter : copy.toggleSortFilter}</span>
          </button>
        </div>
      </div>

      {interactiveOpen ? (
        <div
          className="acf-w56-table-filterbar"
          data-testid="inline-table-filterbar"
        >
          <label className="acf-w56-table-search-wrap">
            <SearchOutlined aria-hidden />
            <input
              type="text"
              className="acf-w56-table-search-input"
              aria-label={copy.searchAria}
              placeholder={copy.searchPlaceholder}
              data-testid="inline-table-search-input"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            {searchQuery ? (
              <button
                type="button"
                className="acf-w56-sheet-search-clear"
                aria-label={copy.clearSearch}
                data-testid="inline-table-search-clear"
                onClick={() => setSearchQuery('')}
              >
                <CloseCircleOutlined aria-hidden />
              </button>
            ) : null}
          </label>
          <span className="acf-w56-table-meta" data-testid="inline-table-meta">
            {copy.rowSummary(
              displayedRows.length,
              baseTableData.rows.length,
              baseTableData.headers.length,
            )}
          </span>
        </div>
      ) : null}

      {/* Original rendered Markdown table stays mounted (hidden while interactive view is active) */}
      <div
        ref={sourceContainerRef}
        className={[
          'acf-w56-table-body',
          interactiveOpen ? 'acf-w56-table-source--hidden' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-testid="inline-table-source"
      >
        {children}
      </div>

      {interactiveOpen ? (
        <div className="acf-w56-table-body" data-testid="inline-table-interactive-wrap">
          {baseTableData.headers.length === 0 && baseTableData.rows.length === 0 ? (
            <div className="acf-w56-table-empty">{copy.emptyTable}</div>
          ) : (
            <table
              className="acf-w56-table-interactive"
              data-testid="inline-table-interactive"
            >
              <thead>
                <tr>
                  {baseTableData.headers.map((header, colIdx) => {
                    const isSorted = sortState?.columnIndex === colIdx;
                    const sortDir = isSorted ? sortState.direction : null;
                    const ariaSort =
                      sortDir === 'asc'
                        ? 'ascending'
                        : sortDir === 'desc'
                          ? 'descending'
                          : 'none';
                    const align = baseTableData.alignments[colIdx] ?? 'left';

                    return (
                      <th
                        key={colIdx}
                        scope="col"
                        aria-sort={ariaSort}
                        style={{ textAlign: align }}
                      >
                        <button
                          type="button"
                          className="acf-w56-table-sort-btn"
                          data-sorted={isSorted ? 'true' : undefined}
                          data-sort-dir={sortDir ?? undefined}
                          data-testid={`inline-table-sort-col-${colIdx}`}
                          aria-label={copy.sortByColumn(header)}
                          onClick={() => handleCycleSort(colIdx)}
                        >
                          <span>{header}</span>
                          <span className="acf-w56-table-sort-indicator" aria-hidden>
                            {sortDir === 'asc' ? (
                              <SortAscendingOutlined />
                            ) : sortDir === 'desc' ? (
                              <SortDescendingOutlined />
                            ) : (
                              <SwapOutlined rotate={90} />
                            )}
                          </span>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {displayedRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={Math.max(1, baseTableData.headers.length)}
                      className="acf-w56-table-empty"
                      data-testid="inline-table-empty-filter"
                    >
                      {copy.emptyFilterResult}
                    </td>
                  </tr>
                ) : (
                  displayedRows.map((row, rowIdx) => (
                    <tr key={rowIdx} data-testid={`inline-table-row-${rowIdx}`}>
                      {baseTableData.headers.map((_, colIdx) => {
                        const align = baseTableData.alignments[colIdx] ?? 'left';
                        return (
                          <td key={colIdx} style={{ textAlign: align }}>
                            {row[colIdx] ?? ''}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      ) : null}
    </div>
  );
}

export const InlineMarkdownTableExport = memo(InlineMarkdownTableExportImpl);
InlineMarkdownTableExport.displayName = 'InlineMarkdownTableExport';

export default InlineMarkdownTableExport;
