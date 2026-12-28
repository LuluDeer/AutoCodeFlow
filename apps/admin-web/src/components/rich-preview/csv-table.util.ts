/**
 * CSV / TSV / JSON 对象数组解析与导出工具（零外部依赖，严格支持 RFC 4180 引号转义）。
 */

export const DEFAULT_CSV_MAX_ROWS = 1000;

export interface ParsedTableColumn {
  key: string;
  title: string;
  index: number;
}

export interface ParsedTableData {
  columns: ParsedTableColumn[];
  rows: string[][];
  /** 已解析展示行数（受 maxRows 上限保护） */
  shownRows: number;
  /** 输入中检测到的数据总行数（含未展示部分） */
  totalRows: number;
  /** 是否因超过 maxRows 而截断 */
  isRowCapped: boolean;
}

function makeUniqueColumns(rawHeaders: string[]): ParsedTableColumn[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((raw, index) => {
    const baseTitle = raw.trim() || `Column ${index + 1}`;
    const count = seen.get(baseTitle) ?? 0;
    seen.set(baseTitle, count + 1);
    const title = count === 0 ? baseTitle : `${baseTitle} (${count + 1})`;
    return { key: `col_${index}`, title, index };
  });
}

/** 自动嗅探首行分隔符（逗号 vs 制表符）。 */
export function detectDelimiter(text: string): ',' | '\t' {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLineEnd = clean.search(/\r?\n/);
  const firstLine = firstLineEnd === -1 ? clean : clean.slice(0, firstLineEnd);
  let commas = 0;
  let tabs = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commas++;
      else if (ch === '\t') tabs++;
    }
  }
  return tabs > commas ? '\t' : ',';
}

/**
 * RFC 4180 流式状态机解析 CSV/TSV：
 *  - 支持引号包裹字段、双引号转义 `""`、引号内嵌换行符；
 *  - 最多物化 `maxRows` 条数据行以保障大文件渲染流畅，同时统计真实总行数。
 */
export function parseDelimitedTable(
  source: string,
  delimiter: ',' | '\t' | 'auto' = 'auto',
  maxRows = DEFAULT_CSV_MAX_ROWS,
): ParsedTableData {
  const clean = source.replace(/^\uFEFF/, '');
  if (!clean.trim()) {
    return { columns: [], rows: [], shownRows: 0, totalRows: 0, isRowCapped: false };
  }

  const sep = delimiter === 'auto' ? detectDelimiter(clean) : delimiter;
  const headerRef: { value: string[] | null } = { value: null };
  const rows: string[][] = [];
  let totalRows = 0;

  let currentRow: string[] = [];
  let field = '';
  let inQuotes = false;
  let atFieldStart = true;

  const commitRow = () => {
    // 跳过文件末尾纯空行
    if (currentRow.length === 1 && currentRow[0] === '' && headerRef.value !== null) {
      currentRow = [];
      return;
    }
    if (headerRef.value === null) {
      if (currentRow.every((c) => c.trim() === '')) {
        currentRow = [];
        return;
      }
      headerRef.value = currentRow;
      currentRow = [];
      return;
    }
    totalRows++;
    if (rows.length < maxRows) {
      rows.push(currentRow);
    }
    currentRow = [];
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (atFieldStart && ch === '"') {
      inQuotes = true;
      atFieldStart = false;
      continue;
    }

    if (ch === sep) {
      currentRow.push(field);
      field = '';
      atFieldStart = true;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      currentRow.push(field);
      field = '';
      atFieldStart = true;
      commitRow();
      continue;
    }

    field += ch;
    atFieldStart = false;
  }

  // 收尾最后一行
  if (field.length > 0 || currentRow.length > 0) {
    currentRow.push(field);
    commitRow();
  }

  const headers = headerRef.value;
  if (!headers || headers.length === 0) {
    return { columns: [], rows: [], shownRows: 0, totalRows: 0, isRowCapped: false };
  }

  // 若存在比表头更宽的行，补齐列头保证不丢数据
  let maxCols = headers.length;
  for (const row of rows) {
    if (row.length > maxCols) maxCols = row.length;
  }
  const paddedHeaders = [...headers];
  while (paddedHeaders.length < maxCols) {
    paddedHeaders.push('');
  }
  const normalizedRows = rows.map((row) => {
    if (row.length === maxCols) return row;
    const next = [...row];
    while (next.length < maxCols) next.push('');
    return next;
  });

  return {
    columns: makeUniqueColumns(paddedHeaders),
    rows: normalizedRows,
    shownRows: normalizedRows.length,
    totalRows,
    isRowCapped: totalRows > maxRows,
  };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function stringifyJsonCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

/** 判断已解析 JSON 值是否为可直接展示为交互表的「对象数组」。 */
export function isJsonObjectArray(value: unknown): value is Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const sampleSize = Math.min(value.length, 20);
  let objectCount = 0;
  for (let i = 0; i < sampleSize; i++) {
    if (isPlainRecord(value[i])) objectCount++;
  }
  return objectCount > 0 && objectCount === sampleSize;
}

/** 解析 JSON 对象数组（支持完整 JSON 数组或 NDJSON/JSONL 每行一个对象）。 */
export function parseJsonTable(
  source: string | unknown[],
  maxRows = DEFAULT_CSV_MAX_ROWS,
): ParsedTableData | null {
  let items: unknown[] | null = null;
  if (Array.isArray(source)) {
    items = source;
  } else {
    const trimmed = source.replace(/^\uFEFF/, '').trim();
    if (!trimmed) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        items = parsed;
      }
    } catch {
      // 尝试按 JSONL / NDJSON 逐行解析
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length >= 1) {
        const parsedLines: unknown[] = [];
        let ok = true;
        for (const line of lines.slice(0, maxRows + 1)) {
          try {
            const obj: unknown = JSON.parse(line);
            if (!isPlainRecord(obj)) {
              ok = false;
              break;
            }
            parsedLines.push(obj);
          } catch {
            ok = false;
            break;
          }
        }
        if (ok && parsedLines.length > 0) {
          items = parsedLines;
        }
      }
    }
  }

  if (!items || !isJsonObjectArray(items)) return null;

  const totalRows = items.length;
  const slice = items.slice(0, maxRows);
  const keyOrder: string[] = [];
  const keySet = new Set<string>();
  for (const item of slice) {
    for (const k of Object.keys(item)) {
      if (!keySet.has(k)) {
        keySet.add(k);
        keyOrder.push(k);
      }
    }
  }
  if (keyOrder.length === 0) return null;

  const rows = slice.map((item) => keyOrder.map((k) => stringifyJsonCell(item[k])));
  return {
    columns: makeUniqueColumns(keyOrder),
    rows,
    shownRows: rows.length,
    totalRows,
    isRowCapped: totalRows > maxRows,
  };
}

function parseSortableNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // 支持千分位逗号、百分比、货币前缀
  const normalized = trimmed.replace(/^[¥$€£]/, '').replace(/%$/, '').replace(/,/g, '');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

/** 单元格智能排序：空值置底；双数值按数值比较；否则按自然字符串比较。 */
export function compareTableCells(a: string, b: string): number {
  const aEmpty = a.trim() === '';
  const bEmpty = b.trim() === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  const aNum = parseSortableNumber(a);
  const bNum = parseSortableNumber(b);
  if (aNum !== null && bNum !== null) {
    return aNum - bNum;
  }
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** 序列化为 RFC 4180 CSV（可选加 UTF-8 BOM 方便 Excel 直接双击打开无中文乱码）。 */
export function serializeCsv(
  headers: string[],
  rows: string[][],
  includeBom = false,
): string {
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
  return `${includeBom ? '\uFEFF' : ''}${lines.join('\r\n')}`;
}

/** 序列化为 TSV（可直接粘贴进 Excel / Google Sheets）。 */
export function serializeTsv(headers: string[], rows: string[][]): string {
  const clean = (cell: string) => cell.replace(/[\t\r\n]+/g, ' ');
  const lines = [headers.map(clean).join('\t')];
  for (const row of rows) {
    lines.push(row.map(clean).join('\t'));
  }
  return lines.join('\n');
}

/** 触发浏览器本地文件下载（安全释放 ObjectURL）。 */
export function downloadTextFile(
  content: string,
  fileName: string,
  mimeType = 'text/csv;charset=utf-8',
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
