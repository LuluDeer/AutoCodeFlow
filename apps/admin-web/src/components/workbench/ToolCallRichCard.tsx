// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1635 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Auto-detecting Rich Tool-Call Output Renderer (inspired by R8 #2).
 *
 * Zero heavy third-party dependencies — safe, accessible, light/dark AA themed:
 * 1. ANSI Shell Output: safe ANSI SGR color-code parser (8/16 semantic CSS classes,
 *    strips OSC/DCS/non-SGR/Bidi escapes, pure React element rendering without raw HTML injection),
 *    exit-code badge, and copy command / copy output buttons.
 * 2. HTTP Response: status badge (2xx green, 3xx blue, 4xx amber, 5xx red),
 *    method + URL bar, latency pill, collapsible headers table, pretty-printed JSON body.
 * 3. Unified Diff: color-coded `+` / `-` / `@@` hunks with dual line-number gutter
 *    and added/removed counter pills.
 * 4. CSV / Tabular Data: lightweight RFC-4180 CSV/TSV parser rendering a scrollable
 *    compact table with column/row count pills and row truncation cap
 *    ("Showing first 50 of N rows").
 * 5. Graceful fallback: pretty-printed JSON or plain text with collapsible expand
 *    for large payloads.
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ApiOutlined,
  CheckOutlined,
  CodeOutlined,
  CopyOutlined,
  DiffOutlined,
  DownOutlined,
  FileTextOutlined,
  RightOutlined,
  TableOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import { groupDigits } from '../../utils/number-format';
import './workbench-streaming-power.css';

export type ToolOutputKind =
  | 'ansi-shell'
  | 'http-response'
  | 'unified-diff'
  | 'csv-table'
  | 'json'
  | 'plain';

export const DEFAULT_MAX_TABLE_ROWS = 50;
export const DEFAULT_COLLAPSE_THRESHOLD_LINES = 24;
export const DEFAULT_COLLAPSE_THRESHOLD_CHARS = 2_400;
const MAX_HIGHLIGHT_CHARS = 120_000;
const COPY_FEEDBACK_MS = 1_600;

/* ── 1. Safe ANSI SGR Parser & Control Sanitizer ────────────────────────── */

export type AnsiColorName =
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'bright-black'
  | 'bright-red'
  | 'bright-green'
  | 'bright-yellow'
  | 'bright-blue'
  | 'bright-magenta'
  | 'bright-cyan'
  | 'bright-white';

export interface AnsiStyleState {
  fg: AnsiColorName | null;
  bg: AnsiColorName | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

export interface AnsiSegment {
  text: string;
  classes: string[];
}

const ANSI_STD_COLORS: readonly AnsiColorName[] = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
];

const ANSI_BRIGHT_COLORS: readonly AnsiColorName[] = [
  'bright-black',
  'bright-red',
  'bright-green',
  'bright-yellow',
  'bright-blue',
  'bright-magenta',
  'bright-cyan',
  'bright-white',
];

const ANSI_16_COLORS: readonly AnsiColorName[] = [
  ...ANSI_STD_COLORS,
  ...ANSI_BRIGHT_COLORS,
];

const ESC = '\u001b';
const BEL = '\u0007';
// Strip Trojan-Source Bidi overrides/isolates and unsafe C0/DEL control bytes (preserving \n, \r, \t).
// eslint-disable-next-line no-control-regex
const UNSAFE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_DETECT_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/;

function emptyAnsiState(): AnsiStyleState {
  return {
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    strike: false,
  };
}

function stateToClasses(state: AnsiStyleState): string[] {
  const classes: string[] = [];
  if (state.bold) classes.push('wb-sp-ansi-bold');
  if (state.dim) classes.push('wb-sp-ansi-dim');
  if (state.italic) classes.push('wb-sp-ansi-italic');
  if (state.underline) classes.push('wb-sp-ansi-underline');
  if (state.strike) classes.push('wb-sp-ansi-strike');
  if (state.fg) classes.push(`wb-sp-ansi-fg-${state.fg}`);
  if (state.bg) classes.push(`wb-sp-ansi-bg-${state.bg}`);
  return classes;
}

function applySgrParams(state: AnsiStyleState, rawParams: string): AnsiStyleState {
  const next: AnsiStyleState = { ...state };
  const parts = rawParams.length === 0 ? [0] : rawParams.split(';').map((p) => (p === '' ? 0 : Number(p)));

  for (let i = 0; i < parts.length; i += 1) {
    const code = parts[i];
    if (!Number.isFinite(code)) continue;

    if (code === 0) {
      next.fg = null;
      next.bg = null;
      next.bold = false;
      next.dim = false;
      next.italic = false;
      next.underline = false;
      next.strike = false;
    } else if (code === 1) {
      next.bold = true;
    } else if (code === 2) {
      next.dim = true;
    } else if (code === 3) {
      next.italic = true;
    } else if (code === 4) {
      next.underline = true;
    } else if (code === 9) {
      next.strike = true;
    } else if (code === 22) {
      next.bold = false;
      next.dim = false;
    } else if (code === 23) {
      next.italic = false;
    } else if (code === 24) {
      next.underline = false;
    } else if (code === 29) {
      next.strike = false;
    } else if (code >= 30 && code <= 37) {
      next.fg = ANSI_STD_COLORS[code - 30];
    } else if (code === 39) {
      next.fg = null;
    } else if (code >= 40 && code <= 47) {
      next.bg = ANSI_STD_COLORS[code - 40];
    } else if (code === 49) {
      next.bg = null;
    } else if (code >= 90 && code <= 97) {
      next.fg = ANSI_BRIGHT_COLORS[code - 90];
    } else if (code >= 100 && code <= 107) {
      next.bg = ANSI_BRIGHT_COLORS[code - 100];
    } else if (code === 38 || code === 48) {
      // Extended 256-color (38;5;N / 48;5;N) or truecolor (38;2;R;G;B / 48;2;R;G;B):
      // map standard 0..15 safely, skip higher codes cleanly without leaking params.
      const mode = parts[i + 1];
      if (mode === 5) {
        const idx = parts[i + 2];
        if (typeof idx === 'number' && idx >= 0 && idx < 16) {
          if (code === 38) next.fg = ANSI_16_COLORS[idx];
          else next.bg = ANSI_16_COLORS[idx];
        }
        i += 2;
      } else if (mode === 2) {
        i += 4;
      }
    }
  }
  return next;
}

/**
 * Match any ANSI / VT escape sequence at `index` (where `input[index] === ESC`).
 * Returns `{ length, sgrParams }` where `sgrParams` is non-null ONLY for safe SGR (`...m`) sequences.
 */
function scanEscapeAt(input: string, index: number): { length: number; sgrParams: string | null } {
  const len = input.length;
  if (index + 1 >= len) return { length: 1, sgrParams: null };
  const next = input[index + 1];

  // CSI: ESC [ <param bytes 0x30..0x3F>* <intermediate 0x20..0x2F>* <final 0x40..0x7E>
  if (next === '[') {
    let j = index + 2;
    const paramStart = j;
    while (j < len) {
      const c = input.charCodeAt(j);
      if (c >= 0x30 && c <= 0x3f) j += 1;
      else break;
    }
    const paramEnd = j;
    const interStart = j;
    while (j < len) {
      const c = input.charCodeAt(j);
      if (c >= 0x20 && c <= 0x2f) j += 1;
      else break;
    }
    if (j < len) {
      const finalCode = input.charCodeAt(j);
      if (finalCode >= 0x40 && finalCode <= 0x7e) {
        const isPureSgr =
          finalCode === 0x6d /* 'm' */ &&
          interStart === j &&
          /^[0-9;]*$/.test(input.slice(paramStart, paramEnd));
        return {
          length: j - index + 1,
          sgrParams: isPureSgr ? input.slice(paramStart, paramEnd) : null,
        };
      }
    }
    return { length: Math.max(2, j - index), sgrParams: null };
  }

  // OSC (ESC ]) — can contain OSC 52 clipboard or OSC 8 hyperlinks; always strip completely.
  if (next === ']') {
    let j = index + 2;
    while (j < len) {
      if (input[j] === BEL) return { length: j - index + 1, sgrParams: null };
      if (input[j] === ESC && input[j + 1] === '\\') return { length: j - index + 2, sgrParams: null };
      j += 1;
    }
    return { length: len - index, sgrParams: null };
  }

  // DCS (P), SOS (X), PM (^), APC (_): terminated by ST (ESC \)
  if (next === 'P' || next === 'X' || next === '^' || next === '_') {
    let j = index + 2;
    while (j < len) {
      if (input[j] === ESC && input[j + 1] === '\\') return { length: j - index + 2, sgrParams: null };
      j += 1;
    }
    return { length: len - index, sgrParams: null };
  }

  // 2-byte escape sequence (e.g. ESC c, ESC 7, ESC 8)
  return { length: 2, sgrParams: null };
}

/** True when text contains ANSI CSI escape sequences. */
export function hasAnsiCodes(text: string): boolean {
  return ANSI_ESCAPE_DETECT_RE.test(text);
}

/**
 * Safely parse ANSI SGR sequences into styled text segments while stripping
 * all unsafe escape sequences (OSC, DCS, cursor moves, C0 control chars, Bidi overrides).
 */
export function parseAnsiSegments(rawInput: string): AnsiSegment[] {
  const normalized = rawInput.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const segments: AnsiSegment[] = [];
  let state = emptyAnsiState();
  let currentClasses = stateToClasses(state);
  let classKey = '';
  let buffer = '';

  const flush = () => {
    if (!buffer) return;
    const clean = buffer.replace(UNSAFE_CONTROL_RE, '');
    buffer = '';
    if (!clean) return;
    const last = segments[segments.length - 1];
    if (last && last.classes.join(' ') === classKey) {
      last.text += clean;
    } else {
      segments.push({ text: clean, classes: [...currentClasses] });
    }
  };

  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === ESC) {
      flush();
      const { length, sgrParams } = scanEscapeAt(normalized, i);
      if (sgrParams !== null) {
        state = applySgrParams(state, sgrParams);
        currentClasses = stateToClasses(state);
        classKey = currentClasses.join(' ');
      }
      i += Math.max(1, length);
    } else {
      buffer += ch;
      i += 1;
    }
  }
  flush();

  return segments;
}

/** Strip all ANSI escapes and unsafe control characters, yielding clean plain text. */
export function stripAnsiAndControl(rawInput: string): string {
  return parseAnsiSegments(rawInput)
    .map((seg) => seg.text)
    .join('');
}

/* ── 2. HTTP Response Detector & Parser ─────────────────────────────────── */

export interface ParsedHttpResponse {
  status: number;
  statusText: string;
  method: string | null;
  url: string | null;
  latencyMs: number | null;
  headers: Array<[string, string]>;
  bodyText: string;
  bodyIsJson: boolean;
}

const HTTP_STATUS_PHRASES: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tryParseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = raw.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

function extractRequestMetaFromArgs(argsPreview?: string | null): {
  method: string | null;
  url: string | null;
  command: string | null;
} {
  if (!argsPreview) return { method: null, url: null, command: null };
  const parsed = tryParseJson(argsPreview);
  if (parsed.ok && isRecord(parsed.value)) {
    const rec = parsed.value;
    const method = typeof rec.method === 'string' && rec.method.trim() ? rec.method.trim().toUpperCase() : null;
    const url =
      typeof rec.url === 'string' && rec.url.trim()
        ? rec.url.trim()
        : typeof rec.endpoint === 'string' && rec.endpoint.trim()
          ? rec.endpoint.trim()
          : null;
    const command =
      typeof rec.command === 'string' && rec.command.trim()
        ? rec.command.trim()
        : typeof rec.cmd === 'string' && rec.cmd.trim()
          ? rec.cmd.trim()
          : typeof rec.script === 'string' && rec.script.trim()
            ? rec.script.trim()
            : null;
    return { method, url, command };
  }
  return { method: null, url: null, command: null };
}

function normalizeHttpBody(rawBody: unknown): { bodyText: string; bodyIsJson: boolean } {
  if (rawBody === undefined || rawBody === null) {
    return { bodyText: '', bodyIsJson: false };
  }
  if (typeof rawBody === 'string') {
    const parsed = tryParseJson(rawBody);
    if (parsed.ok) {
      return { bodyText: JSON.stringify(parsed.value, null, 2), bodyIsJson: true };
    }
    return { bodyText: rawBody, bodyIsJson: false };
  }
  try {
    return { bodyText: JSON.stringify(rawBody, null, 2), bodyIsJson: true };
  } catch {
    return { bodyText: String(rawBody), bodyIsJson: false };
  }
}

function extractHeaders(rawHeaders: unknown): Array<[string, string]> {
  if (Array.isArray(rawHeaders)) {
    const out: Array<[string, string]> = [];
    for (const item of rawHeaders) {
      if (Array.isArray(item) && item.length >= 2) {
        out.push([String(item[0]), String(item[1])]);
      }
    }
    return out;
  }
  if (isRecord(rawHeaders)) {
    return Object.entries(rawHeaders).map(([k, v]) => [
      k,
      Array.isArray(v) ? v.map(String).join(', ') : String(v ?? ''),
    ]);
  }
  return [];
}

/** Detect and parse an HTTP response from either a structured object/JSON or raw HTTP wire text. */
export function parseHttpResponse(
  output: unknown,
  argsPreview?: string | null,
  explicitDurationMs?: number | null,
): ParsedHttpResponse | null {
  const argsMeta = extractRequestMetaFromArgs(argsPreview);

  let obj: Record<string, unknown> | null = null;
  if (isRecord(output)) {
    obj = output;
  } else if (typeof output === 'string') {
    const parsed = tryParseJson(output);
    if (parsed.ok && isRecord(parsed.value)) {
      obj = parsed.value;
    }
  }

  if (obj) {
    const rawStatus =
      typeof obj.status === 'number'
        ? obj.status
        : typeof obj.statusCode === 'number'
          ? obj.statusCode
          : typeof obj.httpStatus === 'number'
            ? obj.httpStatus
            : null;

    const hasHttpSignal =
      'headers' in obj ||
      'body' in obj ||
      'statusText' in obj ||
      'url' in obj ||
      'method' in obj ||
      'latencyMs' in obj ||
      'responseHeaders' in obj;

    if (rawStatus !== null && rawStatus >= 100 && rawStatus <= 599 && hasHttpSignal) {
      const statusText =
        typeof obj.statusText === 'string' && obj.statusText.trim()
          ? obj.statusText.trim()
          : HTTP_STATUS_PHRASES[rawStatus] ?? '';
      const method =
        typeof obj.method === 'string' && obj.method.trim()
          ? obj.method.trim().toUpperCase()
          : argsMeta.method;
      const url =
        typeof obj.url === 'string' && obj.url.trim()
          ? obj.url.trim()
          : argsMeta.url;
      const latencyCandidate =
        explicitDurationMs ??
        (typeof obj.latencyMs === 'number'
          ? obj.latencyMs
          : typeof obj.durationMs === 'number'
            ? obj.durationMs
            : typeof obj.elapsedMs === 'number'
              ? obj.elapsedMs
              : null);
      const latencyMs =
        typeof latencyCandidate === 'number' && Number.isFinite(latencyCandidate) && latencyCandidate >= 0
          ? latencyCandidate
          : null;
      const headers = extractHeaders(obj.headers ?? obj.responseHeaders);
      const rawBody = 'body' in obj ? obj.body : 'data' in obj ? obj.data : undefined;
      const { bodyText, bodyIsJson } = normalizeHttpBody(rawBody);

      return {
        status: Math.trunc(rawStatus),
        statusText,
        method,
        url,
        latencyMs,
        headers,
        bodyText,
        bodyIsJson,
      };
    }
  }

  // Raw HTTP wire format (optional leading `METHOD URL` line followed by `HTTP/1.1 200 OK`)
  if (typeof output === 'string') {
    const normalized = output.replace(/\r\n/g, '\n').trim();
    const lines = normalized.split('\n');
    if (lines.length === 0) return null;

    let statusLineIdx = 0;
    let method = argsMeta.method;
    let url = argsMeta.url;

    const reqMatch = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)$/i.exec(lines[0].trim());
    if (reqMatch && lines.length > 1) {
      method = reqMatch[1].toUpperCase();
      url = reqMatch[2];
      statusLineIdx = 1;
    }

    const statusMatch = /^HTTP\/(?:\d+(?:\.\d+)?)\s+(\d{3})(?:\s+(.*))?$/i.exec(
      lines[statusLineIdx]?.trim() ?? '',
    );
    if (!statusMatch) return null;

    const status = Number(statusMatch[1]);
    const statusText = (statusMatch[2] ?? '').trim() || HTTP_STATUS_PHRASES[status] || '';
    const headers: Array<[string, string]> = [];
    let bodyStart = lines.length;

    for (let i = statusLineIdx + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === '') {
        bodyStart = i + 1;
        break;
      }
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        headers.push([line.slice(0, colonIdx).trim(), line.slice(colonIdx + 1).trim()]);
      }
    }

    const rawBodyStr = lines.slice(bodyStart).join('\n').trim();
    const { bodyText, bodyIsJson } = normalizeHttpBody(rawBodyStr);

    return {
      status,
      statusText,
      method,
      url,
      latencyMs:
        typeof explicitDurationMs === 'number' && Number.isFinite(explicitDurationMs) && explicitDurationMs >= 0
          ? explicitDurationMs
          : null,
      headers,
      bodyText,
      bodyIsJson,
    };
  }

  return null;
}

export function httpStatusTone(status: number): 'success' | 'info' | 'warning' | 'danger' | 'neutral' {
  if (status >= 200 && status < 300) return 'success';
  if (status >= 300 && status < 400) return 'info';
  if (status >= 400 && status < 500) return 'warning';
  if (status >= 500) return 'danger';
  return 'neutral';
}

/* ── 3. Unified Diff Detector & Parser ──────────────────────────────────── */

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'context';

export interface ParsedDiffLine {
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  sign: string;
  content: string;
}

export interface ParsedUnifiedDiff {
  files: string[];
  added: number;
  removed: number;
  lines: ParsedDiffLine[];
  rawText: string;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/;

export function parseUnifiedDiff(rawText: string): ParsedUnifiedDiff | null {
  const normalized = rawText.replace(/\r\n/g, '\n');
  const rawLines = normalized.split('\n');

  const hasGitHeader = rawLines.some((line) => line.startsWith('diff --git '));
  const hasHunkHeader = rawLines.some((line) => HUNK_HEADER_RE.test(line));
  const hasFileMarkers =
    rawLines.some((line) => line.startsWith('--- ')) &&
    rawLines.some((line) => line.startsWith('+++ '));

  if (!hasHunkHeader && !(hasGitHeader && hasFileMarkers)) {
    return null;
  }

  const lines: ParsedDiffLine[] = [];
  const files: string[] = [];
  let oldNum = 0;
  let newNum = 0;
  let inHunk = false;
  let added = 0;
  let removed = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (i === rawLines.length - 1 && line === '') break;

    if (line.startsWith('diff --git ')) {
      inHunk = false;
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (m && m[2] && !files.includes(m[2])) files.push(m[2]);
      lines.push({ kind: 'meta', oldLine: null, newLine: null, sign: '', content: line });
      continue;
    }

    if (
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('index ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode')
    ) {
      if (line.startsWith('+++ ')) {
        const path = line.slice(4).trim().replace(/^b\//, '');
        if (path && path !== '/dev/null' && !files.includes(path)) files.push(path);
      }
      lines.push({ kind: 'meta', oldLine: null, newLine: null, sign: '', content: line });
      continue;
    }

    const hunk = HUNK_HEADER_RE.exec(line);
    if (hunk) {
      inHunk = true;
      oldNum = Number(hunk[1]);
      newNum = Number(hunk[2]);
      lines.push({ kind: 'hunk', oldLine: null, newLine: null, sign: '@@', content: line });
      continue;
    }

    if (inHunk) {
      if (line.startsWith('+')) {
        added += 1;
        lines.push({
          kind: 'add',
          oldLine: null,
          newLine: newNum,
          sign: '+',
          content: line.slice(1),
        });
        newNum += 1;
        continue;
      }
      if (line.startsWith('-')) {
        removed += 1;
        lines.push({
          kind: 'del',
          oldLine: oldNum,
          newLine: null,
          sign: '-',
          content: line.slice(1),
        });
        oldNum += 1;
        continue;
      }
      if (line.startsWith('\\')) {
        lines.push({ kind: 'meta', oldLine: null, newLine: null, sign: '\\', content: line });
        continue;
      }
      lines.push({
        kind: 'context',
        oldLine: oldNum,
        newLine: newNum,
        sign: ' ',
        content: line.startsWith(' ') ? line.slice(1) : line,
      });
      oldNum += 1;
      newNum += 1;
    } else {
      lines.push({ kind: 'meta', oldLine: null, newLine: null, sign: '', content: line });
    }
  }

  return { files, added, removed, lines, rawText: normalized };
}

/* ── 4. Lightweight RFC-4180 CSV / TSV Parser ───────────────────────────── */

export interface ParsedDelimitedTable {
  format: 'CSV' | 'TSV';
  headers: string[];
  rows: string[][];
  totalRows: number;
  columnCount: number;
  rawText: string;
}

function parseDelimitedRows(text: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const len = text.length;
  for (let i = 0; i < len; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (i + 1 < len && text[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }

  return rows;
}

function tryParseTableWithDelimiter(
  rawText: string,
  delimiter: ',' | '\t',
): ParsedDelimitedTable | null {
  const rows = parseDelimitedRows(rawText, delimiter);
  if (rows.length < 2) return null;

  const headers = rows[0];
  const colCount = headers.length;
  if (colCount < 2 || colCount > 50) return null;

  // Guard against ordinary prose sentences containing incidental commas.
  if (headers.some((h) => h.length === 0 || h.length > 80 || h.includes('\n'))) {
    return null;
  }

  const dataRows = rows.slice(1);
  const sample = dataRows.slice(0, 60);
  let exactMatches = 0;
  for (const r of sample) {
    if (Math.abs(r.length - colCount) > 1) return null;
    if (r.length === colCount) exactMatches += 1;
  }

  const minMatchRatio = sample.length <= 3 ? 1 : 0.85;
  if (exactMatches / sample.length < minMatchRatio) {
    return null;
  }

  // Normalize each row length to header column count.
  const normalizedRows = dataRows.map((r) => {
    if (r.length === colCount) return r;
    if (r.length > colCount) return r.slice(0, colCount);
    return [...r, ...Array<string>(colCount - r.length).fill('')];
  });

  return {
    format: delimiter === '\t' ? 'TSV' : 'CSV',
    headers,
    rows: normalizedRows,
    totalRows: normalizedRows.length,
    columnCount: colCount,
    rawText,
  };
}

export function parseDelimitedTable(rawText: string): ParsedDelimitedTable | null {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) return null;
  if (/^HTTP\/\d/i.test(trimmed) || trimmed.startsWith('diff --git ')) return null;

  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? '';
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const commaCount = (firstLine.match(/,/g) ?? []).length;

  if (tabCount >= 1 && tabCount >= commaCount) {
    const tsv = tryParseTableWithDelimiter(trimmed, '\t');
    if (tsv) return tsv;
  }
  if (commaCount >= 1) {
    const csv = tryParseTableWithDelimiter(trimmed, ',');
    if (csv) return csv;
  }
  return null;
}

const NUMERIC_CELL_RE = /^-?\d+(?:,\d{3})*(?:\.\d+)?%?$/;

/* ── 5. Lightweight Zero-Dep JSON Token Renderer ────────────────────────── */

const JSON_TOKEN_RE =
  /("(?:\\u[0-9a-fA-F]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;

function renderHighlightedJson(jsonText: string): ReactNode {
  if (jsonText.length > MAX_HIGHLIGHT_CHARS) {
    return jsonText;
  }
  const nodes: ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  JSON_TOKEN_RE.lastIndex = 0;

  while ((match = JSON_TOKEN_RE.exec(jsonText)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(jsonText.slice(lastIdx, match.index));
    }
    const token = match[0];
    const isKey = Boolean(match[2]);
    let cls = 'wb-sp-json-number';
    if (isKey) {
      cls = 'wb-sp-json-key';
    } else if (token.startsWith('"')) {
      cls = 'wb-sp-json-string';
    } else if (token === 'true' || token === 'false') {
      cls = 'wb-sp-json-boolean';
    } else if (token === 'null') {
      cls = 'wb-sp-json-null';
    }

    if (isKey) {
      const colonPos = token.lastIndexOf(':');
      nodes.push(
        <span key={match.index} className={cls}>
          {token.slice(0, colonPos)}
        </span>,
      );
      nodes.push(token.slice(colonPos));
    } else {
      nodes.push(
        <span key={match.index} className={cls}>
          {token}
        </span>,
      );
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx < jsonText.length) {
    nodes.push(jsonText.slice(lastIdx));
  }
  return nodes;
}

/* ── 6. Auto-Detection Orchestrator ─────────────────────────────────────── */

export interface ShellEnvelopeInfo {
  text: string;
  command: string | null;
  exitCode: number | null;
}

function extractShellEnvelope(
  output: unknown,
  argsPreview?: string | null,
  explicitCommand?: string | null,
  explicitExitCode?: number | null,
): ShellEnvelopeInfo | null {
  const argsMeta = extractRequestMetaFromArgs(argsPreview);
  const resolvedCommand = explicitCommand?.trim() || argsMeta.command;

  if (isRecord(output)) {
    const hasShellFields =
      'stdout' in output || 'stderr' in output || 'exitCode' in output || 'exit_code' in output;
    if (hasShellFields) {
      const stdout = typeof output.stdout === 'string' ? output.stdout : '';
      const stderr = typeof output.stderr === 'string' ? output.stderr : '';
      const combined = stdout && stderr ? `${stdout}\n${stderr}` : stdout || stderr;
      const codeCandidate =
        explicitExitCode ??
        (typeof output.exitCode === 'number'
          ? output.exitCode
          : typeof output.exit_code === 'number'
            ? output.exit_code
            : typeof output.code === 'number'
              ? output.code
              : null);
      const cmdCandidate =
        resolvedCommand ||
        (typeof output.command === 'string' && output.command.trim() ? output.command.trim() : null);
      return {
        text: combined,
        command: cmdCandidate,
        exitCode: typeof codeCandidate === 'number' && Number.isFinite(codeCandidate) ? Math.trunc(codeCandidate) : null,
      };
    }
  }

  if (typeof output === 'string') {
    const parsed = tryParseJson(output);
    if (parsed.ok && isRecord(parsed.value)) {
      const fromObj = extractShellEnvelope(parsed.value, argsPreview, explicitCommand, explicitExitCode);
      if (fromObj) return fromObj;
    }

    let inferredExitCode: number | null =
      typeof explicitExitCode === 'number' && Number.isFinite(explicitExitCode)
        ? Math.trunc(explicitExitCode)
        : null;

    if (inferredExitCode === null) {
      const cleanTail = stripAnsiAndControl(output).trimEnd();
      const tailMatch = /(?:^|\n)(?:exit\s+code|exit\s+status|exited\s+with\s+code)[:\s]+(-?\d+)\s*$/i.exec(
        cleanTail,
      );
      if (tailMatch) {
        inferredExitCode = Number(tailMatch[1]);
      }
    }

    if (hasAnsiCodes(output) || inferredExitCode !== null || resolvedCommand) {
      return {
        text: output,
        command: resolvedCommand,
        exitCode: inferredExitCode,
      };
    }
  }

  return null;
}

export interface DetectedToolOutput {
  kind: ToolOutputKind;
  shell?: ShellEnvelopeInfo;
  http?: ParsedHttpResponse;
  diff?: ParsedUnifiedDiff;
  table?: ParsedDelimitedTable;
  jsonText?: string;
  plainText: string;
}

export function detectToolOutput(options: {
  output: unknown;
  argsPreview?: string | null;
  command?: string | null;
  exitCode?: number | null;
  durationMs?: number | null;
  forcedKind?: ToolOutputKind;
}): DetectedToolOutput {
  const { output, argsPreview, command, exitCode, durationMs, forcedKind } = options;

  if (output === null || output === undefined || output === '') {
    return { kind: forcedKind ?? 'plain', plainText: '' };
  }

  const rawString =
    typeof output === 'string'
      ? output
      : (() => {
          try {
            return JSON.stringify(output, null, 2);
          } catch {
            return String(output);
          }
        })();

  // Unwrap structured diff / csv envelopes if present.
  let diffSource = rawString;
  let tableSource = rawString;
  let structuredTable: ParsedDelimitedTable | null = null;
  const parsedObj = isRecord(output)
    ? output
    : (() => {
        const p = tryParseJson(rawString);
        return p.ok && isRecord(p.value) ? p.value : null;
      })();

  if (parsedObj) {
    if (typeof parsedObj.diff === 'string') diffSource = parsedObj.diff;
    else if (typeof parsedObj.patch === 'string') diffSource = parsedObj.patch;

    if (typeof parsedObj.csv === 'string') tableSource = parsedObj.csv;
    else if (typeof parsedObj.tsv === 'string') tableSource = parsedObj.tsv;
    else if (Array.isArray(parsedObj.columns) && Array.isArray(parsedObj.rows)) {
      const headers = parsedObj.columns.map(String);
      const rows = parsedObj.rows.map((r) =>
        Array.isArray(r) ? r.map((cell) => String(cell ?? '')) : [String(r ?? '')],
      );
      if (headers.length >= 1) {
        structuredTable = {
          format: 'CSV',
          headers,
          rows,
          totalRows: rows.length,
          columnCount: headers.length,
          rawText: [headers.join(','), ...rows.map((r) => r.join(','))].join('\n'),
        };
      }
    }
  }

  const tryHttp = () => parseHttpResponse(output, argsPreview, durationMs);
  const tryDiff = () => parseUnifiedDiff(diffSource);
  const tryTable = () => structuredTable ?? parseDelimitedTable(tableSource);
  const tryShell = () => extractShellEnvelope(output, argsPreview, command, exitCode);

  if (forcedKind) {
    if (forcedKind === 'http-response') {
      const http = tryHttp();
      if (http) return { kind: 'http-response', http, plainText: http.bodyText || rawString };
    }
    if (forcedKind === 'unified-diff') {
      const diff = tryDiff();
      if (diff) return { kind: 'unified-diff', diff, plainText: diff.rawText };
    }
    if (forcedKind === 'csv-table') {
      const table = tryTable();
      if (table) return { kind: 'csv-table', table, plainText: table.rawText };
    }
    if (forcedKind === 'ansi-shell') {
      const shell = tryShell() ?? {
        text: rawString,
        command: command?.trim() || extractRequestMetaFromArgs(argsPreview).command,
        exitCode: typeof exitCode === 'number' && Number.isFinite(exitCode) ? Math.trunc(exitCode) : null,
      };
      return { kind: 'ansi-shell', shell, plainText: stripAnsiAndControl(shell.text) };
    }
    if (forcedKind === 'json') {
      const parsed = typeof output === 'string' ? tryParseJson(output) : { ok: true as const, value: output };
      if (parsed.ok) {
        const jsonText = JSON.stringify(parsed.value, null, 2);
        return { kind: 'json', jsonText, plainText: jsonText };
      }
    }
    return { kind: 'plain', plainText: rawString };
  }

  // Priority 1: HTTP response (strict signature)
  const http = tryHttp();
  if (http) {
    return { kind: 'http-response', http, plainText: http.bodyText || rawString };
  }

  // Priority 2: ANSI escapes present OR explicit shell envelope ({ stdout, stderr, exitCode })
  const shell = tryShell();
  const isExplicitShellEnvelope =
    shell !== null &&
    (hasAnsiCodes(shell.text) ||
      (parsedObj !== null &&
        ('stdout' in parsedObj || 'stderr' in parsedObj || 'exitCode' in parsedObj || 'exit_code' in parsedObj)));
  if (isExplicitShellEnvelope && shell) {
    return { kind: 'ansi-shell', shell, plainText: stripAnsiAndControl(shell.text) };
  }

  // Priority 3: Unified diff
  const diff = tryDiff();
  if (diff) {
    return { kind: 'unified-diff', diff, plainText: diff.rawText };
  }

  // Priority 4: CSV / TSV tabular data
  const table = tryTable();
  if (table) {
    return { kind: 'csv-table', table, plainText: table.rawText };
  }

  // Priority 5: Clean shell output with command / exitCode metadata (no ANSI codes)
  if (shell) {
    return { kind: 'ansi-shell', shell, plainText: stripAnsiAndControl(shell.text) };
  }

  // Priority 6: Pretty-printed JSON object / array
  if (typeof output !== 'string') {
    return { kind: 'json', jsonText: rawString, plainText: rawString };
  }
  const parsedJson = tryParseJson(rawString);
  if (parsedJson.ok) {
    const jsonText = JSON.stringify(parsedJson.value, null, 2);
    return { kind: 'json', jsonText, plainText: jsonText };
  }

  // Priority 7: Plain text fallback
  return { kind: 'plain', plainText: rawString };
}

/* ── 7. Bilingual Copy (Zero unregistered i18n keys) ────────────────────── */

interface RichCardCopy {
  emptyOutput: string;
  shellLabel: string;
  httpLabel: string;
  diffLabel: string;
  jsonLabel: string;
  plainLabel: string;
  exitBadge: (code: number) => string;
  copyCommand: string;
  copyOutput: string;
  copyBody: string;
  copyDiff: string;
  copyRaw: string;
  copied: string;
  copyFailed: string;
  headersToggle: (count: number) => string;
  tableSummary: (cols: number, rows: number) => string;
  tableTruncated: (shown: number, total: number) => string;
  expandPayload: (hiddenLines: number) => string;
  collapsePayload: string;
  linesCount: (count: number) => string;
}

const EN_COPY: RichCardCopy = {
  emptyOutput: 'No output',
  shellLabel: 'Shell',
  httpLabel: 'HTTP',
  diffLabel: 'Diff',
  jsonLabel: 'JSON',
  plainLabel: 'Output',
  exitBadge: (code) => `exit ${code}`,
  copyCommand: 'Copy command',
  copyOutput: 'Copy output',
  copyBody: 'Copy body',
  copyDiff: 'Copy diff',
  copyRaw: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed',
  headersToggle: (count) => `Headers (${groupDigits(count)})`,
  tableSummary: (cols, rows) => `${groupDigits(cols)} cols · ${groupDigits(rows)} rows`,
  tableTruncated: (shown, total) =>
    `Showing first ${groupDigits(shown)} of ${groupDigits(total)} rows`,
  expandPayload: (hiddenLines) =>
    hiddenLines > 0 ? `Show all (+${groupDigits(hiddenLines)} lines)` : 'Show full output',
  collapsePayload: 'Collapse',
  linesCount: (count) => `${groupDigits(count)} lines`,
};

const ZH_COPY: RichCardCopy = {
  emptyOutput: '暂无输出',
  shellLabel: '终端输出',
  httpLabel: 'HTTP 响应',
  diffLabel: '代码变更',
  jsonLabel: 'JSON',
  plainLabel: '输出',
  exitBadge: (code) => `退出码 ${code}`,
  copyCommand: '复制命令',
  copyOutput: '复制输出',
  copyBody: '复制正文',
  copyDiff: '复制差异',
  copyRaw: '复制',
  copied: '已复制',
  copyFailed: '复制失败',
  headersToggle: (count) => `响应头 (${groupDigits(count)})`,
  tableSummary: (cols, rows) => `${groupDigits(cols)} 列 · ${groupDigits(rows)} 行`,
  tableTruncated: (shown, total) =>
    `仅展示前 ${groupDigits(shown)} / 共 ${groupDigits(total)} 行`,
  expandPayload: (hiddenLines) =>
    hiddenLines > 0 ? `展开全部 (+${groupDigits(hiddenLines)} 行)` : '展开全部输出',
  collapsePayload: '收起',
  linesCount: (count) => `${groupDigits(count)} 行`,
};

function formatLatency(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  return `${(ms / 1_000).toFixed(2)}s`;
}

/* ── 8. Tactile Honest Copy Button ──────────────────────────────────────── */

function CopyActionButton({
  value,
  label,
  copiedLabel,
  failedLabel,
  testId,
}: {
  value: string;
  label: string;
  copiedLabel: string;
  failedLabel: string;
  testId: string;
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(timerRef.current);
    }
  }, []);

  const handleCopy = useCallback(async () => {
    const ok = await copyText(value);
    setState(ok ? 'copied' : 'error');
    if (timerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(timerRef.current);
    }
    if (typeof window !== 'undefined') {
      timerRef.current = window.setTimeout(() => {
        setState('idle');
        timerRef.current = null;
      }, COPY_FEEDBACK_MS);
    }
  }, [value]);

  const cls = [
    'wb-sp-action-btn',
    state === 'copied' ? 'wb-sp-action-btn--copied' : '',
    state === 'error' ? 'wb-sp-action-btn--error' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={cls}
      data-testid={testId}
      data-copy-state={state}
      onClick={handleCopy}
    >
      {state === 'copied' ? (
        <CheckOutlined aria-hidden="true" />
      ) : (
        <CopyOutlined aria-hidden="true" />
      )}
      <span>
        {state === 'copied' ? copiedLabel : state === 'error' ? failedLabel : label}
      </span>
    </button>
  );
}

/* ── 9. Component Props & Renderer ──────────────────────────────────────── */

export interface ToolCallRichCardProps {
  /** Tool name (e.g. `shell.exec`, `http.fetch`, `git.diff`, `sql.query`). */
  toolName?: string;
  /** Optional raw/previewed arguments string (used to extract shell command or HTTP method/URL). */
  argsPreview?: string | null;
  /** Tool call output (raw string or structured JSON object). */
  output: unknown;
  /** Explicit shell command override. */
  command?: string | null;
  /** Explicit shell exit code override. */
  exitCode?: number | null;
  /** Explicit HTTP latency or execution duration in ms. */
  durationMs?: number | null;
  /** Optional forced renderer kind; omit for auto-detection. */
  kind?: ToolOutputKind;
  /** Maximum rows rendered in CSV/TSV tables before truncation notice (default: 50). */
  maxTableRows?: number;
  /** Line threshold before folding long text/JSON/ANSI/diff payloads (default: 24). */
  collapseThresholdLines?: number;
  /** Character threshold before folding large payloads (default: 2400). */
  collapseThresholdChars?: number;
  /** Invoked when user expands or collapses a large payload. */
  onToggleExpand?: (expanded: boolean) => void;
  className?: string;
  dataTestId?: string;
}

function truncateTextLines(
  text: string,
  maxLines: number,
  maxChars: number,
): { preview: string; truncated: boolean; totalLines: number; hiddenLines: number } {
  const lines = text.split('\n');
  const totalLines = lines.length;
  if (totalLines <= maxLines && text.length <= maxChars) {
    return { preview: text, truncated: false, totalLines, hiddenLines: 0 };
  }
  const slicedByLines = lines.slice(0, maxLines).join('\n');
  const preview =
    slicedByLines.length > maxChars
      ? `${slicedByLines.slice(0, maxChars)}…`
      : slicedByLines;
  const shownLines = preview.split('\n').length;
  return {
    preview,
    truncated: true,
    totalLines,
    hiddenLines: Math.max(0, totalLines - shownLines),
  };
}

export const ToolCallRichCard = memo(function ToolCallRichCard({
  toolName,
  argsPreview,
  output,
  command,
  exitCode,
  durationMs,
  kind,
  maxTableRows = DEFAULT_MAX_TABLE_ROWS,
  collapseThresholdLines = DEFAULT_COLLAPSE_THRESHOLD_LINES,
  collapseThresholdChars = DEFAULT_COLLAPSE_THRESHOLD_CHARS,
  onToggleExpand,
  className,
  dataTestId = 'tool-call-rich-card',
}: ToolCallRichCardProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const [expanded, setExpanded] = useState(false);
  const [headersOpen, setHeadersOpen] = useState(false);
  const headersPanelId = useId();

  const detected = useMemo(
    () =>
      detectToolOutput({
        output,
        argsPreview,
        command,
        exitCode,
        durationMs,
        forcedKind: kind,
      }),
    [output, argsPreview, command, exitCode, durationMs, kind],
  );

  const handleToggleExpand = useCallback(() => {
    setExpanded((prev) => {
      const next = !prev;
      onToggleExpand?.(next);
      return next;
    });
  }, [onToggleExpand]);

  const cardClass = ['wb-sp-rich-card', className ?? ''].filter(Boolean).join(' ');

  // ── A. ANSI Shell Output ────────────────────────────────────────────────
  if (detected.kind === 'ansi-shell' && detected.shell) {
    const { text, command: shellCmd, exitCode: shellExit } = detected.shell;
    const cleanOutput = stripAnsiAndControl(text);
    const foldInfo = truncateTextLines(text, collapseThresholdLines, collapseThresholdChars);
    const visibleRaw = expanded ? text : foldInfo.preview;
    const segments = parseAnsiSegments(visibleRaw);

    return (
      <div
        className={cardClass}
        data-testid={dataTestId}
        data-output-kind="ansi-shell"
        data-exit-code={shellExit !== null ? shellExit : undefined}
      >
        <div className="wb-sp-rich-header">
          <div className="wb-sp-rich-header-lead">
            <span className="wb-sp-kind-icon" aria-hidden="true">
              <CodeOutlined />
            </span>
            {shellCmd ? (
              <span
                className="wb-sp-command-preview"
                title={shellCmd}
                data-testid={`${dataTestId}-command`}
              >
                $ {shellCmd}
              </span>
            ) : (
              <span className="wb-sp-pill">{toolName || copy.shellLabel}</span>
            )}
            {shellExit !== null ? (
              <span
                className={`wb-sp-pill ${
                  shellExit === 0 ? 'wb-sp-pill--success' : 'wb-sp-pill--danger'
                }`}
                data-testid={`${dataTestId}-exit-code`}
              >
                {copy.exitBadge(shellExit)}
              </span>
            ) : null}
          </div>
          <div className="wb-sp-rich-header-actions">
            {shellCmd ? (
              <CopyActionButton
                value={shellCmd}
                label={copy.copyCommand}
                copiedLabel={copy.copied}
                failedLabel={copy.copyFailed}
                testId={`${dataTestId}-copy-command`}
              />
            ) : null}
            {cleanOutput ? (
              <CopyActionButton
                value={cleanOutput}
                label={copy.copyOutput}
                copiedLabel={copy.copied}
                failedLabel={copy.copyFailed}
                testId={`${dataTestId}-copy-output`}
              />
            ) : null}
          </div>
        </div>

        {segments.length === 0 ? (
          <div className="wb-sp-empty-output">{copy.emptyOutput}</div>
        ) : (
          <pre
            className={`wb-sp-code-viewport${expanded ? ' wb-sp-code-viewport--expanded' : ''}`}
            data-testid={`${dataTestId}-ansi-body`}
          >
            {segments.map((seg, idx) =>
              seg.classes.length > 0 ? (
                <span key={idx} className={seg.classes.join(' ')}>
                  {seg.text}
                </span>
              ) : (
                <span key={idx}>{seg.text}</span>
              ),
            )}
          </pre>
        )}

        {foldInfo.truncated ? (
          <div className="wb-sp-fold-footer">
            <span>{copy.linesCount(foldInfo.totalLines)}</span>
            <button
              type="button"
              className="wb-sp-expand-btn"
              data-testid={`${dataTestId}-toggle-expand`}
              aria-expanded={expanded}
              onClick={handleToggleExpand}
            >
              {expanded ? <UpOutlined aria-hidden="true" /> : <DownOutlined aria-hidden="true" />}
              <span>{expanded ? copy.collapsePayload : copy.expandPayload(foldInfo.hiddenLines)}</span>
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  // ── B. HTTP Response ────────────────────────────────────────────────────
  if (detected.kind === 'http-response' && detected.http) {
    const { status, statusText, method, url, latencyMs, headers, bodyText, bodyIsJson } = detected.http;
    const tone = httpStatusTone(status);
    const statusPillClass =
      tone === 'neutral' ? 'wb-sp-pill' : `wb-sp-pill wb-sp-pill--${tone}`;
    const foldInfo = truncateTextLines(bodyText, collapseThresholdLines, collapseThresholdChars);
    const visibleBody = expanded ? bodyText : foldInfo.preview;

    return (
      <div
        className={cardClass}
        data-testid={dataTestId}
        data-output-kind="http-response"
        data-http-status={status}
        data-http-tone={tone}
      >
        <div className="wb-sp-rich-header">
          <div className="wb-sp-rich-header-lead">
            <span className="wb-sp-kind-icon" aria-hidden="true">
              <ApiOutlined />
            </span>
            <span className={statusPillClass} data-testid={`${dataTestId}-http-status`}>
              {statusText ? `${status} ${statusText}` : String(status)}
            </span>
            {method ? (
              <span className="wb-sp-http-method" data-testid={`${dataTestId}-http-method`}>
                {method}
              </span>
            ) : null}
            {url ? (
              <span className="wb-sp-http-url" title={url} data-testid={`${dataTestId}-http-url`}>
                {url}
              </span>
            ) : null}
            {latencyMs !== null ? (
              <span className="wb-sp-pill" data-testid={`${dataTestId}-http-latency`}>
                {formatLatency(latencyMs)}
              </span>
            ) : null}
          </div>
          <div className="wb-sp-rich-header-actions">
            {bodyText ? (
              <CopyActionButton
                value={bodyText}
                label={copy.copyBody}
                copiedLabel={copy.copied}
                failedLabel={copy.copyFailed}
                testId={`${dataTestId}-copy-output`}
              />
            ) : null}
          </div>
        </div>

        {headers.length > 0 ? (
          <>
            <button
              type="button"
              className="wb-sp-http-headers-toggle"
              aria-expanded={headersOpen}
              aria-controls={headersPanelId}
              data-testid={`${dataTestId}-http-headers-toggle`}
              onClick={() => setHeadersOpen((open) => !open)}
            >
              <span
                className={`wb-sp-chevron${headersOpen ? ' wb-sp-chevron--open' : ''}`}
                aria-hidden="true"
              >
                <RightOutlined />
              </span>
              <span>{copy.headersToggle(headers.length)}</span>
            </button>
            {headersOpen ? (
              <div
                id={headersPanelId}
                className="wb-sp-http-headers-wrap"
                data-testid={`${dataTestId}-http-headers-table`}
              >
                <table className="wb-sp-http-headers-table">
                  <tbody>
                    {headers.map(([key, value], idx) => (
                      <tr key={`${key}-${idx}`}>
                        <th scope="row">{key}</th>
                        <td>{value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        ) : null}

        {bodyText ? (
          <pre
            className={`wb-sp-code-viewport${expanded ? ' wb-sp-code-viewport--expanded' : ''}`}
            data-testid={`${dataTestId}-http-body`}
          >
            {bodyIsJson ? renderHighlightedJson(visibleBody) : visibleBody}
          </pre>
        ) : (
          <div className="wb-sp-empty-output">{copy.emptyOutput}</div>
        )}

        {foldInfo.truncated ? (
          <div className="wb-sp-fold-footer">
            <span>{copy.linesCount(foldInfo.totalLines)}</span>
            <button
              type="button"
              className="wb-sp-expand-btn"
              data-testid={`${dataTestId}-toggle-expand`}
              aria-expanded={expanded}
              onClick={handleToggleExpand}
            >
              {expanded ? <UpOutlined aria-hidden="true" /> : <DownOutlined aria-hidden="true" />}
              <span>{expanded ? copy.collapsePayload : copy.expandPayload(foldInfo.hiddenLines)}</span>
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  // ── C. Unified Diff ─────────────────────────────────────────────────────
  if (detected.kind === 'unified-diff' && detected.diff) {
    const { files, added, removed, lines, rawText } = detected.diff;
    const diffCap = Math.max(collapseThresholdLines, 32);
    const isFoldable = lines.length > diffCap;
    const visibleLines = expanded || !isFoldable ? lines : lines.slice(0, diffCap);

    return (
      <div
        className={cardClass}
        data-testid={dataTestId}
        data-output-kind="unified-diff"
        data-diff-added={added}
        data-diff-removed={removed}
      >
        <div className="wb-sp-rich-header">
          <div className="wb-sp-rich-header-lead">
            <span className="wb-sp-kind-icon" aria-hidden="true">
              <DiffOutlined />
            </span>
            <span className="wb-sp-command-preview" title={files.join(', ') || copy.diffLabel}>
              {files.length > 0 ? files.join(', ') : toolName || copy.diffLabel}
            </span>
            <span
              className="wb-sp-pill wb-sp-pill--success"
              data-testid={`${dataTestId}-diff-added`}
            >
              +{groupDigits(added)}
            </span>
            <span
              className="wb-sp-pill wb-sp-pill--danger"
              data-testid={`${dataTestId}-diff-removed`}
            >
              -{groupDigits(removed)}
            </span>
          </div>
          <div className="wb-sp-rich-header-actions">
            <CopyActionButton
              value={rawText}
              label={copy.copyDiff}
              copiedLabel={copy.copied}
              failedLabel={copy.copyFailed}
              testId={`${dataTestId}-copy-output`}
            />
          </div>
        </div>

        <div
          className={`wb-sp-diff-scroll${expanded ? ' wb-sp-diff-scroll--expanded' : ''}`}
          data-testid={`${dataTestId}-diff-body`}
        >
          <table className="wb-sp-diff-table">
            <tbody>
              {visibleLines.map((line, idx) => (
                <tr key={idx} className={`wb-sp-diff-row--${line.kind}`} data-diff-kind={line.kind}>
                  <td className="wb-sp-diff-gutter" aria-hidden="true">
                    {line.oldLine ?? ''}
                  </td>
                  <td className="wb-sp-diff-gutter" aria-hidden="true">
                    {line.newLine ?? ''}
                  </td>
                  <td className="wb-sp-diff-sign" aria-hidden="true">
                    {line.sign}
                  </td>
                  <td className="wb-sp-diff-code">{line.content}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {isFoldable ? (
          <div className="wb-sp-fold-footer">
            <span>{copy.linesCount(lines.length)}</span>
            <button
              type="button"
              className="wb-sp-expand-btn"
              data-testid={`${dataTestId}-toggle-expand`}
              aria-expanded={expanded}
              onClick={handleToggleExpand}
            >
              {expanded ? <UpOutlined aria-hidden="true" /> : <DownOutlined aria-hidden="true" />}
              <span>
                {expanded ? copy.collapsePayload : copy.expandPayload(lines.length - diffCap)}
              </span>
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  // ── D. CSV / TSV Compact Table ──────────────────────────────────────────
  if (detected.kind === 'csv-table' && detected.table) {
    const { format, headers, rows, totalRows, columnCount, rawText } = detected.table;
    const safeCap = Math.max(1, Math.trunc(maxTableRows));
    const shownRows = rows.slice(0, safeCap);
    const isTruncated = totalRows > shownRows.length;

    return (
      <div
        className={cardClass}
        data-testid={dataTestId}
        data-output-kind="csv-table"
        data-table-cols={columnCount}
        data-table-rows={totalRows}
      >
        <div className="wb-sp-rich-header">
          <div className="wb-sp-rich-header-lead">
            <span className="wb-sp-kind-icon" aria-hidden="true">
              <TableOutlined />
            </span>
            <span className="wb-sp-pill wb-sp-pill--info">{format}</span>
            <span className="wb-sp-pill" data-testid={`${dataTestId}-table-summary`}>
              {copy.tableSummary(columnCount, totalRows)}
            </span>
          </div>
          <div className="wb-sp-rich-header-actions">
            <CopyActionButton
              value={rawText}
              label={copy.copyRaw}
              copiedLabel={copy.copied}
              failedLabel={copy.copyFailed}
              testId={`${dataTestId}-copy-output`}
            />
          </div>
        </div>

        <div className="wb-sp-csv-scroll">
          <table className="wb-sp-csv-table" data-testid={`${dataTestId}-csv-table`}>
            <thead>
              <tr>
                {headers.map((header, idx) => (
                  <th key={`${header}-${idx}`} scope="col">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shownRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      title={cell}
                      className={NUMERIC_CELL_RE.test(cell) ? 'wb-sp-csv-cell--num' : undefined}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {isTruncated ? (
          <div
            className="wb-sp-csv-truncation"
            data-testid={`${dataTestId}-csv-truncation`}
          >
            <span>{copy.tableTruncated(shownRows.length, totalRows)}</span>
          </div>
        ) : null}
      </div>
    );
  }

  // ── E. Graceful Fallback: Formatted JSON or Plain Text ──────────────────
  const isJson = detected.kind === 'json' && typeof detected.jsonText === 'string';
  const bodyText = isJson ? (detected.jsonText as string) : detected.plainText;

  if (!bodyText) {
    return (
      <div
        className={cardClass}
        data-testid={dataTestId}
        data-output-kind={detected.kind}
      >
        <div className="wb-sp-empty-output">{copy.emptyOutput}</div>
      </div>
    );
  }

  const foldInfo = truncateTextLines(bodyText, collapseThresholdLines, collapseThresholdChars);
  const visibleText = expanded ? bodyText : foldInfo.preview;

  return (
    <div
      className={cardClass}
      data-testid={dataTestId}
      data-output-kind={detected.kind}
    >
      <div className="wb-sp-rich-header">
        <div className="wb-sp-rich-header-lead">
          <span className="wb-sp-kind-icon" aria-hidden="true">
            <FileTextOutlined />
          </span>
          <span className="wb-sp-pill">
            {isJson ? copy.jsonLabel : toolName || copy.plainLabel}
          </span>
          {foldInfo.totalLines > 1 ? (
            <span className="wb-sp-pill">{copy.linesCount(foldInfo.totalLines)}</span>
          ) : null}
        </div>
        <div className="wb-sp-rich-header-actions">
          <CopyActionButton
            value={bodyText}
            label={copy.copyRaw}
            copiedLabel={copy.copied}
            failedLabel={copy.copyFailed}
            testId={`${dataTestId}-copy-output`}
          />
        </div>
      </div>

      <pre
        className={`wb-sp-code-viewport${expanded ? ' wb-sp-code-viewport--expanded' : ''}`}
        data-testid={`${dataTestId}-fallback-body`}
      >
        {isJson ? renderHighlightedJson(visibleText) : visibleText}
      </pre>

      {foldInfo.truncated ? (
        <div className="wb-sp-fold-footer">
          <span>{copy.linesCount(foldInfo.totalLines)}</span>
          <button
            type="button"
            className="wb-sp-expand-btn"
            data-testid={`${dataTestId}-toggle-expand`}
            aria-expanded={expanded}
            onClick={handleToggleExpand}
          >
            {expanded ? <UpOutlined aria-hidden="true" /> : <DownOutlined aria-hidden="true" />}
            <span>{expanded ? copy.collapsePayload : copy.expandPayload(foldInfo.hiddenLines)}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
});

ToolCallRichCard.displayName = 'ToolCallRichCard';

export default ToolCallRichCard;
