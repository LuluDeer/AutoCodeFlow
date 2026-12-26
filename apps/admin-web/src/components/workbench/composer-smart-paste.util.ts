/**
 * Pure utilities for the Workbench Composer smart-paste & client-side secret guard:
 *  1. HTML `<table>` -> GFM Markdown table converter (Excel / Confluence / BI pastes);
 *  2. Long-text paste (> 5,000 chars) detector & snippet naming helpers;
 *  3. Clipboard / drag-and-drop file extraction helpers;
 *  4. Fast-path, zero-allocation-on-clean-text client-side secret pattern detector &
 *     prefix-preserving masker (API keys, Bearer tokens, JWTs, PEM private keys,
 *     database connection URL passwords).
 */

export const LONG_PASTE_THRESHOLD_CHARS = 5_000;
export const PASTED_SNIPPET_BASENAME = 'pasted-snippet';
export const PASTED_SNIPPET_EXT = '.txt';

const PASTED_SNIPPET_NAME_RE = /^pasted-snippet(?:-\d+)?\.txt$/;

export type SecretFindingKind =
  | 'api_key'
  | 'bearer_token'
  | 'jwt'
  | 'pem_private_key'
  | 'db_url_password';

export interface SecretDetectionSummary {
  readonly count: number;
  readonly kinds: readonly SecretFindingKind[];
}

export interface SecretMaskResult {
  readonly masked: string;
  readonly count: number;
  readonly kinds: readonly SecretFindingKind[];
}

const EMPTY_SECRET_DETECTION: SecretDetectionSummary = Object.freeze({
  count: 0,
  kinds: Object.freeze([]),
});

/**
 * Literal substring markers used for a zero-allocation fast-path pre-check.
 * Normal typing without any of these substrings skips every regex immediately.
 */
const SECRET_FAST_MARKERS: readonly string[] = [
  'PRIVATE KEY',
  'eyJ',
  '://',
  'Bearer ',
  'bearer ',
  'BEARER ',
  'sk-',
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'ghr_',
  'github_pat_',
  'glpat-',
  'xox',
  'AKIA',
  'ASIA',
  'AIza',
  'whsec_',
  'rk_live_',
  'rk_test_',
  'pk_live_',
  'hf_',
  'npm_',
  'pypi-',
];

const PEM_COMPLETE_RE =
  /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)([\s\S]*?)(-----END [A-Z0-9 ]*PRIVATE KEY-----)/g;

const PEM_TRUNCATED_RE =
  /(-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----\r?\n)([A-Za-z0-9+/=\r\n]{24,})/g;

const JWT_RE =
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{12,}\b/g;

const BEARER_RE = /\b(Bearer)(\s+)([A-Za-z0-9._~+/=-]{16,})\b/gi;

const DB_URL_PASSWORD_RE =
  /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|clickhouse):\/\/[^:/@\s]{1,64}:)([^@\s]{3,})(@)/gi;

const PROVIDER_API_KEY_RE =
  /\b(?:sk-(?:proj-|ant-api\d*-|svcacct-|live-|test-)?[A-Za-z0-9_-]{20,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{14,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|(?:rk|pk|whsec)_(?:live|test)_[A-Za-z0-9]{16,}|(?:hf|npm)_[A-Za-z0-9]{24,}|pypi-[A-Za-z0-9_-]{32,})\b/g;

const ALREADY_MASKED_PASSWORD_RE =
  /^(?:\*+|\[REDACTED[^\]]*\]|<[^>]+>|\$\{[^}]+\}|%[A-Z0-9_]+%)$/i;

function hasPotentialSecretMarker(text: string): boolean {
  if (text.length < 16) return false;
  for (let i = 0; i < SECRET_FAST_MARKERS.length; i += 1) {
    if (text.indexOf(SECRET_FAST_MARKERS[i]) !== -1) return true;
  }
  return false;
}

function recordKind(kinds: SecretFindingKind[], kind: SecretFindingKind): void {
  if (!kinds.includes(kind)) kinds.push(kind);
}

function maskProviderKeyPreservePrefix(token: string): string {
  const dashIdx = token.indexOf('-');
  const underIdx = token.indexOf('_');
  if (token.startsWith('sk-proj-')) return `${token.slice(0, 11)}***`;
  if (token.startsWith('sk-ant-')) return `${token.slice(0, 10)}***`;
  if (token.startsWith('github_pat_')) return `${token.slice(0, 14)}***`;
  if (dashIdx > 0 && dashIdx <= 6) {
    return `${token.slice(0, dashIdx + 4)}***`;
  }
  if (underIdx > 0 && underIdx <= 6) {
    return `${token.slice(0, underIdx + 4)}***`;
  }
  return `${token.slice(0, 6)}***`;
}

function isRedactedPemBody(body: string): boolean {
  const trimmed = body.trim();
  return trimmed === '[REDACTED_PRIVATE_KEY]' || trimmed === '***';
}

interface TransformStats {
  count: number;
  kinds: SecretFindingKind[];
}

function applySecretMaskRules(text: string): {
  masked: string;
  stats: TransformStats;
} {
  const stats: TransformStats = { count: 0, kinds: [] };
  let out = text;

  if (out.indexOf('PRIVATE KEY') !== -1) {
    out = out.replace(
      PEM_COMPLETE_RE,
      (full, header: string, body: string, footer: string) => {
        if (isRedactedPemBody(body)) return full;
        stats.count += 1;
        recordKind(stats.kinds, 'pem_private_key');
        return `${header}\n[REDACTED_PRIVATE_KEY]\n${footer}`;
      },
    );
    out = out.replace(
      PEM_TRUNCATED_RE,
      (full, header: string, body: string) => {
        if (isRedactedPemBody(body)) return full;
        stats.count += 1;
        recordKind(stats.kinds, 'pem_private_key');
        return `${header}[REDACTED_PRIVATE_KEY]`;
      },
    );
  }

  if (out.indexOf('://') !== -1) {
    out = out.replace(
      DB_URL_PASSWORD_RE,
      (full, prefix: string, password: string, at: string) => {
        if (ALREADY_MASKED_PASSWORD_RE.test(password)) return full;
        stats.count += 1;
        recordKind(stats.kinds, 'db_url_password');
        return `${prefix}***${at}`;
      },
    );
  }

  if (out.indexOf('eyJ') !== -1) {
    out = out.replace(JWT_RE, (token: string) => {
      stats.count += 1;
      recordKind(stats.kinds, 'jwt');
      return `${token.slice(0, 8)}***`;
    });
  }

  out = out.replace(PROVIDER_API_KEY_RE, (token: string) => {
    stats.count += 1;
    recordKind(stats.kinds, 'api_key');
    return maskProviderKeyPreservePrefix(token);
  });

  if (
    out.indexOf('Bearer ') !== -1 ||
    out.indexOf('bearer ') !== -1 ||
    out.indexOf('BEARER ') !== -1
  ) {
    out = out.replace(
      BEARER_RE,
      (full, scheme: string, gap: string, secret: string) => {
        if (secret.includes('***')) return full;
        stats.count += 1;
        recordKind(stats.kinds, 'bearer_token');
        return `${scheme}${gap}${secret.slice(0, 4)}***`;
      },
    );
  }

  return { masked: out, stats };
}

/**
 * Detects credential patterns purely client-side.
 * Zero allocations when text has no candidate secret markers.
 */
export function detectSecretsInText(text: string): SecretDetectionSummary {
  if (!hasPotentialSecretMarker(text)) return EMPTY_SECRET_DETECTION;
  const { stats } = applySecretMaskRules(text);
  if (stats.count === 0) return EMPTY_SECRET_DETECTION;
  return { count: stats.count, kinds: stats.kinds };
}

/**
 * Detects credentials across the composer prompt and injectable text attachments.
 */
export function detectSecretsAcrossInputs(
  prompt: string,
  extraTexts: readonly string[],
): SecretDetectionSummary {
  const promptSummary = detectSecretsInText(prompt);
  let totalCount = promptSummary.count;
  const kinds: SecretFindingKind[] = [...promptSummary.kinds];
  for (let i = 0; i < extraTexts.length; i += 1) {
    const summary = detectSecretsInText(extraTexts[i]);
    if (summary.count > 0) {
      totalCount += summary.count;
      for (const kind of summary.kinds) recordKind(kinds, kind);
    }
  }
  if (totalCount === 0) return EMPTY_SECRET_DETECTION;
  return { count: totalCount, kinds };
}

/**
 * Prefix-preserving client-side credential masker.
 * Guaranteed idempotent: `detectSecretsInText(maskSecretsInText(s).masked).count === 0`.
 */
export function maskSecretsInText(text: string): SecretMaskResult {
  if (!hasPotentialSecretMarker(text)) {
    return { masked: text, count: 0, kinds: EMPTY_SECRET_DETECTION.kinds };
  }
  const { masked, stats } = applySecretMaskRules(text);
  return { masked, count: stats.count, kinds: stats.kinds };
}

/* ── Long-text paste helpers ────────────────────────────────────────────── */

export function isLongTextPaste(text: string): boolean {
  return text.length > LONG_PASTE_THRESHOLD_CHARS;
}

export function isPastedSnippetName(name: string): boolean {
  return PASTED_SNIPPET_NAME_RE.test(name);
}

export function makePastedSnippetName(existingNames: readonly string[]): string {
  const taken = new Set(existingNames);
  const base = `${PASTED_SNIPPET_BASENAME}${PASTED_SNIPPET_EXT}`;
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${PASTED_SNIPPET_BASENAME}-${index}${PASTED_SNIPPET_EXT}`)) {
    index += 1;
  }
  return `${PASTED_SNIPPET_BASENAME}-${index}${PASTED_SNIPPET_EXT}`;
}

export function formatSnippetCharCount(chars: number): string {
  if (chars >= 10_000) return `${(chars / 1_000).toFixed(0)}k`;
  if (chars >= 1_000) return `${(chars / 1_000).toFixed(1)}k`;
  return String(chars);
}

/* ── HTML <table> -> GFM Markdown converter ─────────────────────────────── */

type TableAlign = 'left' | 'center' | 'right';

function normalizeTableCellText(cell: Element): string {
  const clone = cell.cloneNode(true) as Element;
  const breaks = clone.querySelectorAll('br');
  for (let i = 0; i < breaks.length; i += 1) {
    breaks[i].replaceWith(' ');
  }
  const raw = (clone.textContent ?? '').replace(/\u00a0/g, ' ');
  return raw
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\|/g, '\\|');
}

function readCellAlignment(cell: Element): TableAlign {
  const alignAttr = (cell.getAttribute('align') ?? '').trim().toLowerCase();
  const styleAttr = (cell.getAttribute('style') ?? '').toLowerCase();
  if (alignAttr === 'center' || /text-align\s*:\s*center/.test(styleAttr)) {
    return 'center';
  }
  if (alignAttr === 'right' || /text-align\s*:\s*right/.test(styleAttr)) {
    return 'right';
  }
  return 'left';
}

function alignmentRule(align: TableAlign): string {
  if (align === 'center') return ':---:';
  if (align === 'right') return '---:';
  return '---';
}

function collectDirectTableRows(table: Element): Element[] {
  const rows: Element[] = [];
  const sections = Array.from(table.children);
  for (const child of sections) {
    const tag = child.tagName.toUpperCase();
    if (tag === 'TR') {
      rows.push(child);
    } else if (tag === 'THEAD' || tag === 'TBODY' || tag === 'TFOOT') {
      for (const grand of Array.from(child.children)) {
        if (grand.tagName.toUpperCase() === 'TR') rows.push(grand);
      }
    }
  }
  return rows;
}

function convertSingleTableToGfm(table: Element): string | null {
  const trList = collectDirectTableRows(table);
  if (trList.length === 0) return null;

  const matrix: string[][] = [];
  const alignments: TableAlign[] = [];
  let hasHeaderTag = false;

  for (const tr of trList) {
    const cells = Array.from(tr.children).filter((el) => {
      const tag = el.tagName.toUpperCase();
      return tag === 'TH' || tag === 'TD';
    });
    if (cells.length === 0) continue;

    const rowValues: string[] = [];
    for (const cell of cells) {
      if (cell.tagName.toUpperCase() === 'TH') hasHeaderTag = true;
      const spanRaw = Number.parseInt(cell.getAttribute('colspan') ?? '1', 10);
      const span =
        Number.isFinite(spanRaw) && spanRaw > 1 ? Math.min(spanRaw, 20) : 1;
      const colIdx = rowValues.length;
      if (alignments[colIdx] === undefined) {
        alignments[colIdx] = readCellAlignment(cell);
      }
      rowValues.push(normalizeTableCellText(cell));
      for (let extra = 1; extra < span; extra += 1) {
        rowValues.push('');
      }
    }
    if (rowValues.some((v) => v.length > 0)) {
      matrix.push(rowValues);
    }
  }

  if (matrix.length === 0) return null;
  const colCount = matrix.reduce((max, row) => Math.max(max, row.length), 0);
  if (colCount === 0) return null;
  // Skip 1x1 non-header wrapper tables commonly emitted by rich editors.
  if (matrix.length === 1 && colCount === 1 && !hasHeaderTag) return null;

  const padRow = (row: string[]): string => {
    const padded = Array.from({ length: colCount }, (_, i) => row[i] ?? '');
    return `| ${padded.join(' | ')} |`;
  };

  const headerLine = padRow(matrix[0]);
  const separatorLine = `| ${Array.from({ length: colCount }, (_, i) =>
    alignmentRule(alignments[i] ?? 'left'),
  ).join(' | ')} |`;
  const bodyLines = matrix.slice(1).map(padRow);
  return [headerLine, separatorLine, ...bodyLines].join('\n');
}

/**
 * Converts pasted HTML containing one or more `<table>` elements into clean
 * GitHub Flavored Markdown tables. Returns `null` when no tabular data exists.
 */
export function convertHtmlTableToMarkdown(html: string): string | null {
  if (!html || !/<table[\s>]/i.test(html)) return null;
  if (typeof DOMParser === 'undefined') return null;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const allTables = Array.from(doc.querySelectorAll('table'));
  // Only process top-level tables (avoid duplicating nested layout tables).
  const topTables = allTables.filter(
    (table) => !table.parentElement?.closest('table'),
  );
  const converted: string[] = [];
  for (const table of topTables) {
    const md = convertSingleTableToGfm(table);
    if (md) converted.push(md);
  }
  return converted.length > 0 ? converted.join('\n\n') : null;
}

/* ── Clipboard & drag-and-drop file helpers ─────────────────────────────── */

function extensionFromMime(mimeType: string): string {
  const normalized = mimeType.toLowerCase().trim();
  if (normalized === 'image/png') return 'png';
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return 'jpg';
  if (normalized === 'image/webp') return 'webp';
  if (normalized === 'image/gif') return 'gif';
  if (normalized === 'image/svg+xml') return 'svg';
  if (normalized === 'application/pdf') return 'pdf';
  if (normalized.startsWith('text/')) return 'txt';
  return 'bin';
}

function ensureNamedClipboardFile(file: File, index: number): File {
  if (file.name && file.name.trim().length > 0) return file;
  const ext = extensionFromMime(file.type || 'image/png');
  const name = `pasted-image-${index + 1}.${ext}`;
  try {
    return new File([file], name, {
      type: file.type || 'application/octet-stream',
      lastModified: file.lastModified || Date.now(),
    });
  } catch {
    return file;
  }
}

/**
 * Extracts files/images from a paste event's `clipboardData` (supporting both
 * `clipboardData.files` and `clipboardData.items` for screenshots).
 */
export function extractClipboardFiles(
  clipboardData: DataTransfer | null | undefined,
): File[] {
  if (!clipboardData) return [];
  const direct = Array.from(clipboardData.files ?? []);
  if (direct.length > 0) {
    return direct.map((file, idx) => ensureNamedClipboardFile(file, idx));
  }
  const items = Array.from(clipboardData.items ?? []);
  const extracted: File[] = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file) extracted.push(ensureNamedClipboardFile(file, extracted.length));
  }
  return extracted;
}

/**
 * Returns true when a drag event carries OS files (ignoring plain text drags).
 */
export function hasFileDragPayload(
  dataTransfer: DataTransfer | null | undefined,
): boolean {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes('Files')) return true;
  return (dataTransfer.files?.length ?? 0) > 0;
}
