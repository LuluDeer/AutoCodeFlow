import { client } from './client';

/** Report format supported by the Agent Session Report Export endpoints. */
export type SessionReportFormat = 'markdown' | 'html';

/**
 * Aggregated metrics returned alongside every Markdown / HTML session report.
 * Mirrors backend `SessionReportStats` from `session-export.types.ts`.
 */
export interface SessionReportStats {
  totalSteps: number;
  totalToolCalls: number;
  failedToolCalls: number;
  totalApprovals: number;
  pendingApprovals: number;
  totalDeliverables: number;
  totalTokensIn: number;
  totalTokensOut: number;
  /** Sum of micro-USD across priced steps; `null` means cost was not recorded. */
  totalCostMicroUsd: number | null;
  truncatedToolOutputs: number;
  truncatedSteps: number;
  deliverablesTruncated: boolean;
  contentChars: number;
  contentBytes: number;
}

/**
 * JSON envelope unwrapped from:
 * - `GET /api/agent/sessions/:id/export/markdown`
 * - `GET /api/agent/sessions/:id/export/html`
 */
export interface SessionReportExportPayload {
  filename: string;
  contentType: string;
  content: string;
  exportedAt: string;
  stats: SessionReportStats;
}

/**
 * JSON payload unwrapped from existing raw transcript endpoint:
 * - `GET /api/agent/sessions/:id/export`
 */
export interface SessionRawTranscriptPayload {
  exportedAt: string;
  session: Record<string, unknown>;
  steps: unknown[];
  toolCalls: unknown[];
  approvals: unknown[];
  [key: string]: unknown;
}

export type PrintableHtmlResult =
  | { ok: true }
  | { ok: false; reason: 'empty_content' | 'popup_blocked' | 'unsupported' };

/** Allow extra headroom for sessions with large timelines / tool outputs. */
const SESSION_EXPORT_TIMEOUT_MS = 60_000;

/**
 * Defense-in-depth meta CSP applied to HTML report previews & printable Blob windows:
 * blocks all scripts and external fetches while preserving inline report styles and data URIs.
 */
const REPORT_HTML_META_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;";

const REVOKE_DOWNLOAD_DELAY_MS = 1_000;
const REVOKE_PRINT_DELAY_MS = 60_000;
const PRINT_FALLBACK_DELAY_MS = 450;

/**
 * Fetch a redacted, structured Markdown report for an Agent session.
 * Endpoint: `GET /api/agent/sessions/:id/export/markdown`
 */
export async function fetchSessionMarkdownReport(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionReportExportPayload> {
  const encodedId = encodeURIComponent(sessionId.trim());
  return client.get<SessionReportExportPayload>(
    `/agent/sessions/${encodedId}/export/markdown`,
    {
      ...(signal ? { signal } : {}),
      timeout: SESSION_EXPORT_TIMEOUT_MS,
    },
  );
}

/**
 * Fetch a redacted, self-contained printable HTML report for an Agent session.
 * Endpoint: `GET /api/agent/sessions/:id/export/html`
 */
export async function fetchSessionHtmlReport(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionReportExportPayload> {
  const encodedId = encodeURIComponent(sessionId.trim());
  return client.get<SessionReportExportPayload>(
    `/agent/sessions/${encodedId}/export/html`,
    {
      ...(signal ? { signal } : {}),
      timeout: SESSION_EXPORT_TIMEOUT_MS,
    },
  );
}

/**
 * Fetch the existing raw JSON transcript for an Agent session.
 * Endpoint: `GET /api/agent/sessions/:id/export`
 */
export async function fetchSessionRawTranscript(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionRawTranscriptPayload> {
  const encodedId = encodeURIComponent(sessionId.trim());
  return client.get<SessionRawTranscriptPayload>(
    `/agent/sessions/${encodedId}/export`,
    {
      ...(signal ? { signal } : {}),
      timeout: SESSION_EXPORT_TIMEOUT_MS,
    },
  );
}

/**
 * Sanitize a download filename so path separators, control characters, and
 * filesystem-reserved characters cannot alter the target location.
 */
export function sanitizeDownloadFilename(
  filename: string | null | undefined,
  fallback: string,
): string {
  const raw = typeof filename === 'string' ? filename : '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 31 || code === 127) continue;
    cleaned += raw[i];
  }
  cleaned = cleaned
    .replace(/[/\\]+/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+/, '')
    .slice(0, 180)
    .trim();

  return cleaned || fallback;
}

/**
 * Trigger a browser file download using a temporary Blob URL and a detached
 * anchor element, deferring URL revocation so Safari/Firefox reliably capture the file.
 */
export function downloadBlobSafely(
  content: Blob | BlobPart,
  filename: string,
  contentType = 'application/octet-stream',
): string {
  const safeName = sanitizeDownloadFilename(filename, 'session-report.txt');
  const blob =
    content instanceof Blob ? content : new Blob([content], { type: contentType });
  const objectUrl = URL.createObjectURL(blob);

  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = safeName;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, REVOKE_DOWNLOAD_DELAY_MS);
  }

  return safeName;
}

/**
 * Download a Markdown or HTML report payload returned by `fetchSession*Report`.
 */
export function downloadSessionReportFile(
  payload: Pick<SessionReportExportPayload, 'content' | 'filename' | 'contentType'>,
  fallbackFilename: string,
): string {
  return downloadBlobSafely(
    payload.content,
    payload.filename || fallbackFilename,
    payload.contentType || 'text/plain; charset=utf-8',
  );
}

/**
 * Serialize and download a raw JSON session transcript.
 */
export function downloadSessionJsonTranscript(
  sessionId: string,
  transcript: unknown,
): string {
  const shortId = sessionId.trim().slice(0, 36) || 'session';
  const jsonText = JSON.stringify(transcript, null, 2);
  return downloadBlobSafely(
    jsonText,
    `agent-session-${shortId}.json`,
    'application/json; charset=utf-8',
  );
}

/**
 * Inject a strict `<meta http-equiv="Content-Security-Policy">` into an HTML
 * report if not already present, ensuring zero script execution in previews
 * and Blob print windows.
 */
export function hardenReportHtml(htmlContent: string): string {
  if (!htmlContent) return '';
  if (/http-equiv\s*=\s*["']?content-security-policy/i.test(htmlContent)) {
    return htmlContent;
  }
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${REPORT_HTML_META_CSP}">`;
  const headMatch = /<head(\s[^>]*)?>/i.exec(htmlContent);
  if (headMatch && headMatch.index !== undefined) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${htmlContent.slice(0, insertAt)}\n${metaTag}${htmlContent.slice(insertAt)}`;
  }
  return `<!doctype html><html><head><meta charset="utf-8">${metaTag}</head><body>${htmlContent}</body></html>`;
}

/**
 * Open a CSP-hardened self-contained HTML report in a new browser window and
 * trigger the native print dialog (Save as PDF).
 *
 * Must be invoked directly inside a user click gesture to avoid browser popup blockers.
 */
export function openPrintableHtmlReport(htmlContent: string): PrintableHtmlResult {
  if (!htmlContent.trim()) {
    return { ok: false, reason: 'empty_content' };
  }
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return { ok: false, reason: 'unsupported' };
  }

  const securedHtml = hardenReportHtml(htmlContent);
  const blob = new Blob([securedHtml], { type: 'text/html; charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);

  const printWin = window.open(objectUrl, '_blank');
  if (!printWin) {
    URL.revokeObjectURL(objectUrl);
    return { ok: false, reason: 'popup_blocked' };
  }

  // Sever opener immediately; combined with strict meta CSP (script-src 'none'),
  // the report window cannot reach back to the parent console.
  try {
    printWin.opener = null;
  } catch {
    /* ignore cross-realm assignment restriction */
  }

  let printed = false;
  let revoked = false;

  const revokeOnce = () => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(objectUrl);
  };

  const triggerPrintOnce = () => {
    if (printed) return;
    printed = true;
    try {
      printWin.focus();
      printWin.print();
    } catch {
      /* User can still print manually via Ctrl+P / Cmd+P */
    }
  };

  try {
    printWin.addEventListener('load', triggerPrintOnce, { once: true });
    printWin.addEventListener('afterprint', revokeOnce, { once: true });
    printWin.addEventListener('pagehide', revokeOnce, { once: true });
  } catch {
    /* Fallback timer below still triggers print and cleanup */
  }

  window.setTimeout(triggerPrintOnce, PRINT_FALLBACK_DELAY_MS);
  window.setTimeout(revokeOnce, REVOKE_PRINT_DELAY_MS);

  return { ok: true };
}

/**
 * Extract a concise Markdown executive summary (title, metadata table, summary,
 * conclusion, and deliverables table) for fast clipboard sharing into tickets or Wikis.
 */
export function extractMarkdownSummary(
  markdown: string,
  stats?: SessionReportStats,
  lang: 'zh' | 'en' = 'zh',
): string {
  const normalized = markdown.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';

  const timelineSectionIndex = normalized.search(/\n##\s+3\.\s+/);
  if (timelineSectionIndex <= 0) {
    return normalized;
  }

  const summaryPart = normalized.slice(0, timelineSectionIndex).trimEnd();
  if (!stats) return summaryPart;

  const footer =
    lang === 'en'
      ? `\n\n> *Summary excerpt — full report contains ${stats.totalSteps} steps, ${stats.totalToolCalls} tool calls, and ${stats.totalApprovals} approvals.*`
      : `\n\n> *以上为会话报告摘要——完整报告含 ${stats.totalSteps} 步对话、${stats.totalToolCalls} 次工具调用、${stats.totalApprovals} 条审批记录。*`;

  return `${summaryPart}${footer}`;
}

/**
 * Format micro-USD cost consistently with the backend report renderer.
 * Preserves `null` as an explicit "not recorded" label instead of fabricating `$0`.
 */
export function formatReportCostMicroUsd(
  microUsd: number | null | undefined,
  notRecordedLabel: string,
): string {
  if (microUsd === null || microUsd === undefined || !Number.isFinite(microUsd)) {
    return notRecordedLabel;
  }
  const roundedMicro = Math.round(microUsd);
  if (roundedMicro === 0) return '$0.0000';
  const sign = roundedMicro < 0 ? '-' : '';
  const absMicro = Math.abs(roundedMicro);
  if (absMicro < 10_000) {
    const whole = Math.floor(absMicro / 1_000_000);
    const frac = String(absMicro % 1_000_000).padStart(6, '0');
    return `${sign}$${whole}.${frac}`;
  }
  const tenThousandths = Math.round(absMicro / 100);
  const whole = Math.floor(tenThousandths / 10_000);
  const frac = String(tenThousandths % 10_000).padStart(4, '0');
  return `${sign}$${whole}.${frac}`;
}

/** Format byte size into a compact human-readable label. */
export function formatReportBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const sessionExportApi = {
  fetchMarkdown: fetchSessionMarkdownReport,
  fetchHtml: fetchSessionHtmlReport,
  fetchRawTranscript: fetchSessionRawTranscript,
  downloadBlobSafely,
  downloadReportFile: downloadSessionReportFile,
  downloadJsonTranscript: downloadSessionJsonTranscript,
  openPrintableHtmlReport,
  hardenReportHtml,
  extractMarkdownSummary,
};
