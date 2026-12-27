// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1674 > 900、LocalBrowserPreviewDrawer@L936 函数体 901 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Managed Local Co-Browsing Snapshot & Read-Only Console/DOM Inspector Drawer.
 *
 * Inspired by R14 + R9 personal workstation co-browsing workflows:
 *  - Captures bounded, read-only local page snapshots through the main-process localhost-only /
 *    explicit-allowlist bridge (`localAgent:captureBrowserSnapshot`), never executing page JS
 *    and never surfacing `Set-Cookie` / `Authorization` headers.
 *  - Inspects captured console & network errors, page title/headings/DOM text summary,
 *    interactive controls inventory, and allowlisted response headers.
 *  - One-click **"Diagnose Local Page Errors"** action builds a locally redacted `<= 4096`
 *    UTF-8 byte Markdown prompt and dispatches it via `requestWorkbenchPrefill`.
 *
 * Design System & Security Guardrails:
 *  - 100% Tailwind v4 semantic tokens (Light & Dark AA contrast), zero AntD, zero hardcoded hex,
 *    explicit targeted transitions only (`transition-colors`), full `motion-reduce:transition-none`,
 *    keyboard & ARIA accessible.
 *  - Bilingual ZH/EN copy via `getRendererLocale()`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  FileText,
  Globe,
  Lock,
  MousePointerClick,
  Network,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import {
  Badge,
  Button,
  Dialog,
  DialogDescription,
  DialogTitle,
  Input,
  Separator,
  SheetContent,
  cn,
  type StatusTone,
} from '../../ui';
import { requestWorkbenchPrefill } from '../../components/shell/desktop-workstation-events';
import { REDACTED_PLACEHOLDER, redactSensitiveText } from '../../utils/smart-error-detector';
import { utf8ByteLength } from '../git-hunk-parser';

/* ============================================================================
 * 1. Isomorphic View Types & Constants
 * ========================================================================== */

export type LocalBrowserDrawerLocale = 'zh' | 'en';
export type LocalBrowserInspectorTab = 'errors' | 'dom' | 'controls' | 'headers';
export type LocalBrowserErrorFilter = 'all' | 'error' | 'warn';
export type LocalBrowserMatchSourceView = 'default_localhost' | 'explicit_allowlist';
export type LocalBrowserConsoleLevelView = 'error' | 'warn' | 'info';
export type LocalBrowserControlTagView = 'a' | 'button' | 'input' | 'select' | 'textarea' | 'form';

export const LOCAL_BROWSER_DRAWER_PROMPT_MAX_BYTES = 4 * 1024;
export const LOCAL_BROWSER_QUICK_PORTS: readonly number[] = [3000, 5173, 8080, 4173] as const;

export interface LocalBrowserHeadingView {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  id?: string;
}

export interface LocalBrowserInteractiveControlView {
  tag: LocalBrowserControlTagView;
  type?: string;
  role?: string;
  label: string;
  name?: string;
  id?: string;
  href?: string;
  disabled: boolean;
}

export interface LocalBrowserConsoleEntryView {
  level: LocalBrowserConsoleLevelView;
  message: string;
  source?: string;
  line?: number;
  column?: number;
  stack?: string;
  timestamp: string;
}

export interface LocalBrowserNetworkErrorView {
  url: string;
  method: string;
  status: number | null;
  statusText?: string;
  errorText?: string;
  durationMs?: number;
  timestamp: string;
}

export interface LocalBrowserHtmlMetaView {
  lang?: string;
  charset?: string;
  scriptCount: number;
  stylesheetCount: number;
  formCount: number;
  linkCount: number;
}

export interface LocalBrowserSnapshotView {
  id: string;
  url: string;
  finalUrl: string;
  origin: string;
  matchSource: LocalBrowserMatchSourceView;
  capturedAt: string;
  durationMs: number;
  httpStatus: number;
  httpStatusText: string;
  contentType: string;
  bodyBytes: number;
  bodyTruncated: boolean;
  redirectsFollowed: number;
  responseHeaders: Record<string, string>;
  title: string;
  metaDescription: string;
  headings: LocalBrowserHeadingView[];
  interactiveControls: LocalBrowserInteractiveControlView[];
  domTextSummary: string;
  domTextTruncated: boolean;
  htmlMeta: LocalBrowserHtmlMetaView;
  consoleEntries: LocalBrowserConsoleEntryView[];
  networkErrors: LocalBrowserNetworkErrorView[];
  redactionCount: number;
}

export interface LocalBrowserCaptureRequest {
  url: string;
  allowlist?: readonly string[];
  timeoutMs?: number;
}

export type LocalBrowserCaptureResponse =
  | { ok: true; data: LocalBrowserSnapshotView }
  | { ok: false; error: string; errorCode?: string };

export interface LocalBrowserAgentPromptPayload {
  kind: 'local-browser-errors';
  url: string;
  httpStatus: number;
  errorCount: number;
  warningCount: number;
  chipLabel: string;
  promptText: string;
  bytes: number;
  truncated: boolean;
  redactionCount: number;
}

export interface LocalBrowserPreviewDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Initial local dev URL shown in the address bar (defaults to `http://localhost:5173`). */
  initialUrl?: string;
  /** Optional preloaded snapshot for instant inspection or deterministic tests. */
  initialSnapshot?: LocalBrowserSnapshotView | null;
  /** Optional initial explicit allowlist origins (empty by default -> localhost only). */
  initialAllowlist?: readonly string[];
  /**
   * Injectable snapshot capture function. When omitted, reads from
   * `window.electronAPI?.localAgent?.captureBrowserSnapshot` if wired.
   */
  captureSnapshot?: (request: LocalBrowserCaptureRequest) => Promise<LocalBrowserCaptureResponse>;
  /**
   * Callback when clicking "Diagnose Local Page Errors".
   * Defaults to `requestWorkbenchPrefill({ prompt: payload.promptText, source: 'local-browser-errors' })`.
   */
  onDiagnoseErrors?: (payload: LocalBrowserAgentPromptPayload) => void;
  /** Display locale override (defaults to `getRendererLocale()`). */
  locale?: LocalBrowserDrawerLocale;
  className?: string;
}

/* ============================================================================
 * 2. Bilingual Copy Dictionary (ZH / EN)
 * ========================================================================== */

interface LocalBrowserDrawerCopy {
  readonly title: string;
  readonly description: string;
  readonly guardLocalhostBadge: string;
  readonly guardAllowlistBadge: (count: number) => string;
  readonly refreshLabel: string;
  readonly closeLabel: string;
  readonly urlInputLabel: string;
  readonly urlPlaceholder: string;
  readonly captureBtn: string;
  readonly capturingBtn: string;
  readonly quickPortsLabel: string;
  readonly allowlistToggle: (count: number) => string;
  readonly allowlistTitle: string;
  readonly allowlistHint: string;
  readonly allowlistPlaceholder: string;
  readonly allowlistAddBtn: string;
  readonly allowlistRemoveAria: (entry: string) => string;
  readonly allowlistEmpty: string;
  readonly allowlistInvalid: string;
  readonly precheckBlockedTitle: string;
  readonly captureFailedTitle: string;
  readonly bridgeUnavailable: string;
  readonly matchLocalhost: string;
  readonly matchAllowlist: string;
  readonly bodyTruncatedBadge: string;
  readonly redactedBadge: (count: number) => string;
  readonly diagnoseCtaErrors: string;
  readonly diagnoseCtaSummary: string;
  readonly diagnoseSummaryErrors: (errors: number, warns: number) => string;
  readonly diagnoseSummaryClean: string;
  readonly sentFeedback: string;
  readonly copyPromptLabel: string;
  readonly copiedFeedback: string;
  readonly tablistAria: string;
  readonly tabErrors: (count: number) => string;
  readonly tabDom: string;
  readonly tabControls: (count: number) => string;
  readonly tabHeaders: (count: number) => string;
  readonly filterAll: string;
  readonly filterErrors: string;
  readonly filterWarnings: string;
  readonly networkErrorsHeading: string;
  readonly consoleEntriesHeading: string;
  readonly noErrorsEmpty: string;
  readonly noFilteredEntries: string;
  readonly domTitleLabel: string;
  readonly domUntitled: string;
  readonly domMetaStats: (scripts: number, styles: number, forms: number, links: number) => string;
  readonly domHeadingsHeading: string;
  readonly domHeadingsEmpty: string;
  readonly domTextHeading: string;
  readonly domTextTruncatedNote: string;
  readonly domTextEmpty: string;
  readonly controlsEmpty: string;
  readonly controlsDisabledBadge: string;
  readonly headersHeading: string;
  readonly headersEmpty: string;
  readonly headersPrivacyNote: string;
  readonly guardPolicyHeading: string;
  readonly guardRedirectsLabel: (count: number) => string;
  readonly guardBodyCapLabel: string;
  readonly emptyStateTitle: string;
  readonly emptyStateSubtitle: string;
}

export const LOCAL_BROWSER_DRAWER_COPY: Readonly<
  Record<LocalBrowserDrawerLocale, LocalBrowserDrawerCopy>
> = {
  zh: {
    title: '本地协同浏览检查器',
    description: '只读捕获本机开发页 DOM、控制台与网络异常，并在本地脱敏后一键交由 Agent 排障。',
    guardLocalhostBadge: '仅本地只读',
    guardAllowlistBadge: (n) => `本地 + ${n} 条白名单`,
    refreshLabel: '重新捕获快照',
    closeLabel: '关闭本地浏览检查器',
    urlInputLabel: '本地页面地址',
    urlPlaceholder: 'http://localhost:5173',
    captureBtn: '捕获快照',
    capturingBtn: '捕获中…',
    quickPortsLabel: '常用本机端口',
    allowlistToggle: (n) => (n > 0 ? `显式白名单 (${n})` : '显式白名单'),
    allowlistTitle: '显式来源白名单（默认仅放行 localhost / 127.0.0.1 / [::1]）',
    allowlistHint: '仅当需要调试局域网测试机或本机 HTTPS 时添加精确 origin（如 http://192.168.1.50:3000），云元数据与危险协议始终拦截。',
    allowlistPlaceholder: 'http://192.168.1.50:3000 或 https://localhost:5173',
    allowlistAddBtn: '添加',
    allowlistRemoveAria: (entry) => `移除白名单项 ${entry}`,
    allowlistEmpty: '未配置额外来源，当前严格锁定本机回环 HTTP 地址。',
    allowlistInvalid: '来源格式无效或触发安全拦截（禁止通配符、凭据、非 HTTP(S) 协议及云元数据地址）。',
    precheckBlockedTitle: '本地协同浏览守卫已拦截该地址',
    captureFailedTitle: '页面快照捕获失败',
    bridgeUnavailable: '当前环境未挂载本地浏览桥接 IPC，请先完成桌面端主进程接线。',
    matchLocalhost: '本机回环',
    matchAllowlist: '显式白名单',
    bodyTruncatedBadge: '已安全截断至 256 KiB',
    redactedBadge: (n) => `本地脱敏 ${n} 处`,
    diagnoseCtaErrors: '排查本地页面错误',
    diagnoseCtaSummary: '发送页面摘要给 Agent',
    diagnoseSummaryErrors: (errors, warns) =>
      warns > 0 ? `捕获 ${errors} 个错误 · ${warns} 条警告` : `捕获 ${errors} 个页面/网络错误`,
    diagnoseSummaryClean: '未检测到页面错误，可发送只读快照上下文辅助分析',
    sentFeedback: '已填入 Agent 输入框',
    copyPromptLabel: '复制诊断提示词',
    copiedFeedback: '已复制',
    tablistAria: '本地页面检查器视图',
    tabErrors: (n) => (n > 0 ? `错误与控制台 (${n})` : '错误与控制台'),
    tabDom: 'DOM 摘要',
    tabControls: (n) => `交互元素 (${n})`,
    tabHeaders: (n) => `响应头 (${n})`,
    filterAll: '全部',
    filterErrors: '仅错误',
    filterWarnings: '仅警告',
    networkErrorsHeading: '网络请求异常',
    consoleEntriesHeading: '控制台输出与异常',
    noErrorsEmpty: '当前快照未捕获控制台错误或失败的网络请求。',
    noFilteredEntries: '当前筛选条件下暂无条目。',
    domTitleLabel: '页面标题',
    domUntitled: '（无标题文档）',
    domMetaStats: (scripts, styles, forms, links) =>
      `脚本 ${scripts} · 样式 ${styles} · 表单 ${forms} · 链接 ${links}`,
    domHeadingsHeading: '标题大纲 (H1–H6)',
    domHeadingsEmpty: '页面未提取到 H1–H6 标题节点。',
    domTextHeading: '可见 DOM 文本摘要（只读脱敏）',
    domTextTruncatedNote: '已按 4 KiB UTF-8 上限安全截断',
    domTextEmpty: '页面暂无可见文本内容。',
    controlsEmpty: '未提取到按钮、链接或表单交互元素。',
    controlsDisabledBadge: '禁用',
    headersHeading: '白名单响应头（只读）',
    headersEmpty: '响应未包含白名单内的常规头字段。',
    headersPrivacyNote: '敏感头（Set-Cookie、Authorization 等）在主进程侧强制剔除，永不透传。',
    guardPolicyHeading: '只读安全策略',
    guardRedirectsLabel: (n) => `跟随受控重定向：${n} 次`,
    guardBodyCapLabel: '响应体硬上限：256 KiB · 提示词硬上限：4 KiB UTF-8',
    emptyStateTitle: '输入本机开发服务地址以捕获只读快照',
    emptyStateSubtitle: '默认仅允许 http://localhost / 127.0.0.1 / [::1]，不执行页面脚本，自动本地脱敏密钥与 Cookie。',
  },
  en: {
    title: 'Local Co-Browsing Inspector',
    description: 'Capture bounded read-only DOM, console, and network diagnostics from local dev servers with automatic secret redaction.',
    guardLocalhostBadge: 'Localhost Read-Only',
    guardAllowlistBadge: (n) => `Localhost + ${n} Allowlisted`,
    refreshLabel: 'Refresh snapshot',
    closeLabel: 'Close local browser inspector',
    urlInputLabel: 'Local target URL',
    urlPlaceholder: 'http://localhost:5173',
    captureBtn: 'Capture',
    capturingBtn: 'Capturing…',
    quickPortsLabel: 'Quick local ports',
    allowlistToggle: (n) => (n > 0 ? `Allowlist (${n})` : 'Allowlist'),
    allowlistTitle: 'Explicit Origin Allowlist (default permits localhost / 127.0.0.1 / [::1] only)',
    allowlistHint: 'Add an exact origin only when inspecting a LAN dev host or local HTTPS (e.g. http://192.168.1.50:3000). Cloud metadata and unsafe schemes remain blocked.',
    allowlistPlaceholder: 'http://192.168.1.50:3000 or https://localhost:5173',
    allowlistAddBtn: 'Add',
    allowlistRemoveAria: (entry) => `Remove allowlist entry ${entry}`,
    allowlistEmpty: 'No extra origins configured; strictly locked to local loopback HTTP.',
    allowlistInvalid: 'Invalid or blocked origin (wildcards, credentials, non-HTTP(S) schemes, and cloud metadata hosts are forbidden).',
    precheckBlockedTitle: 'Blocked by Local Co-Browsing Guard',
    captureFailedTitle: 'Snapshot Capture Failed',
    bridgeUnavailable: 'Local browser snapshot IPC bridge is not wired in this environment yet.',
    matchLocalhost: 'Localhost',
    matchAllowlist: 'Allowlist',
    bodyTruncatedBadge: 'Capped at 256 KiB',
    redactedBadge: (n) => `${n} redacted locally`,
    diagnoseCtaErrors: 'Diagnose Local Page Errors',
    diagnoseCtaSummary: 'Send Page Context to Agent',
    diagnoseSummaryErrors: (errors, warns) =>
      warns > 0
        ? `${errors} error${errors === 1 ? '' : 's'} · ${warns} warning${warns === 1 ? '' : 's'} captured`
        : `${errors} page/network error${errors === 1 ? '' : 's'} captured`,
    diagnoseSummaryClean: 'No page errors detected; snapshot context is ready for Agent inspection',
    sentFeedback: 'Prefilled Agent composer',
    copyPromptLabel: 'Copy diagnostic prompt',
    copiedFeedback: 'Copied',
    tablistAria: 'Local browser inspector views',
    tabErrors: (n) => (n > 0 ? `Errors & Console (${n})` : 'Errors & Console'),
    tabDom: 'DOM Summary',
    tabControls: (n) => `Controls (${n})`,
    tabHeaders: (n) => `Headers (${n})`,
    filterAll: 'All',
    filterErrors: 'Errors',
    filterWarnings: 'Warnings',
    networkErrorsHeading: 'Network Failures',
    consoleEntriesHeading: 'Console Output & Exceptions',
    noErrorsEmpty: 'No console errors or failed network requests captured in this snapshot.',
    noFilteredEntries: 'No entries match the current filter.',
    domTitleLabel: 'Document Title',
    domUntitled: '(Untitled document)',
    domMetaStats: (scripts, styles, forms, links) =>
      `${scripts} scripts · ${styles} stylesheets · ${forms} forms · ${links} links`,
    domHeadingsHeading: 'Heading Outline (H1–H6)',
    domHeadingsEmpty: 'No H1–H6 headings discovered in this page.',
    domTextHeading: 'Visible DOM Text Summary (Read-Only Redacted)',
    domTextTruncatedNote: 'Safely truncated to 4 KiB UTF-8 budget',
    domTextEmpty: 'No visible text content captured.',
    controlsEmpty: 'No buttons, links, or form controls discovered.',
    controlsDisabledBadge: 'disabled',
    headersHeading: 'Allowlisted Response Headers (Read-Only)',
    headersEmpty: 'No allowlisted headers returned by the response.',
    headersPrivacyNote: 'Sensitive headers (Set-Cookie, Authorization, etc.) are stripped in main process and never exposed.',
    guardPolicyHeading: 'Read-Only Guard Policy',
    guardRedirectsLabel: (n) => `Guarded redirects followed: ${n}`,
    guardBodyCapLabel: 'Body hard cap: 256 KiB · Agent prompt cap: 4 KiB UTF-8',
    emptyStateTitle: 'Enter a local dev server URL to capture a read-only snapshot',
    emptyStateSubtitle: 'Permits http://localhost / 127.0.0.1 / [::1] by default, never runs page JS, and locally redacts secrets and cookies.',
  },
};

/* ============================================================================
 * 3. Renderer-Side Pure Pre-Validation, Redaction & <= 4 KiB Prompt Formatter
 * ========================================================================== */

const DEFAULT_LOCALHOST_HOSTS = new Set<string>(['localhost', '127.0.0.1', '[::1]']);
const CLOUD_METADATA_HOSTS = new Set<string>([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'metadata.azure.internal',
  'metadata.aws.internal',
  'instance-data',
]);
const SENSITIVE_QUERY_RE =
  /^(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|session[_-]?token|csrf[_-]?token|bearer[_-]?token|executor[_-]?token|client[_-]?secret|signing[_-]?secret|jwt[_-]?secret|private[_-]?key|password|passwd|pwd|secret|token|jwt|auth|authorization|cookie|session|sessionid|sid|key|signature|sig)$/i;
const COOKIE_VALUE_RE =
  /(\b(?:set-cookie|cookie)\b\s*:\s*)(?!\[REDACTED\])([^\r\n]{3,512})/gi;
const COOKIE_KV_RE =
  /(\b(?:sessionid|connect\.sid|JSESSIONID|PHPSESSID|csrftoken|_csrf|auth_session)\b\s*=\s*)(?!\[REDACTED\])([^\s"',;}\]\n]{3,256})/gi;

function hasAsciiControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function mappedIpv6ToIpv4(host: string): [number, number, number, number] | null {
  if (!host.startsWith('[') || !host.endsWith(']')) return null;
  const inner = host.slice(1, -1).toLowerCase();
  if (!inner.startsWith('::ffff:')) return null;
  const tail = inner.slice('::ffff:'.length);
  const direct = parseIpv4(tail);
  if (direct) return direct;
  const hex = tail.split(':');
  if (hex.length === 2 && /^[0-9a-f]{1,4}$/.test(hex[0]) && /^[0-9a-f]{1,4}$/.test(hex[1])) {
    const hi = parseInt(hex[0], 16);
    const lo = parseInt(hex[1], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }
  return null;
}

function isBlockedMetadataHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (CLOUD_METADATA_HOSTS.has(lower) || lower.includes('169.254.169.254')) return true;
  const ip = parseIpv4(lower) ?? mappedIpv6ToIpv4(lower);
  if (ip) {
    if (ip[0] === 169 && ip[1] === 254) return true;
    if (ip[0] === 0) return true;
  }
  if (lower.startsWith('[') && lower.endsWith(']')) {
    const inner = lower.slice(1, -1);
    if (inner === '::' || inner === '::0' || inner.startsWith('fd00:ec2:')) return true;
    const first = inner.split(':')[0] ?? '';
    if (/^fe[89ab][0-9a-f]$/.test(first)) return true;
  }
  return false;
}

function effectivePort(protocol: 'http:' | 'https:', port: string): string {
  if (port) return port;
  return protocol === 'https:' ? '443' : '80';
}

/** Validates an explicit allowlist origin entry for renderer UX (main process re-validates authoritatively). */
export function normalizeRendererAllowlistEntry(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || hasAsciiControlChars(trimmed) || /\s/.test(trimmed)) {
    return null;
  }
  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) return null;
    candidate = `http://${candidate}`;
  }
  const schemeIdx = candidate.indexOf('://');
  const after = candidate.slice(schemeIdx + 3);
  const pathIdx = after.search(/[/?#]/);
  const authority = pathIdx === -1 ? after : after.slice(0, pathIdx);
  if (authority.includes('@') || authority.includes('\\')) return null;

  let wildcardPort = false;
  if (candidate.endsWith(':*')) {
    wildcardPort = true;
    candidate = candidate.slice(0, -2);
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  if (parsed.search || parsed.hash) return null;
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname.includes('*') || hostname.endsWith('.')) return null;
  if (isBlockedMetadataHost(hostname)) return null;
  const port = wildcardPort ? '*' : effectivePort(parsed.protocol, parsed.port);
  return `${parsed.protocol}//${hostname}:${port}`;
}

export type RendererUrlPrecheckResult =
  | { ok: true; normalizedUrl: string }
  | { ok: false; errorCode: string; reason: string };

/** Lightweight renderer-side mirror of the main-process URL guard for instant UI feedback. */
export function validateLocalBrowserInputUrl(
  rawUrl: string,
  allowlist: readonly string[] = [],
  locale: LocalBrowserDrawerLocale = 'zh',
): RendererUrlPrecheckResult {
  if (hasAsciiControlChars(rawUrl)) {
    return {
      ok: false,
      errorCode: 'control_chars_blocked',
      reason: locale === 'en' ? 'Control characters are blocked in URLs.' : 'URL 中禁止包含控制字符。',
    };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorCode: 'invalid_url',
      reason: locale === 'en' ? 'Enter a local http:// URL.' : '请输入有效的本地 http:// 地址。',
    };
  }
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (!schemeMatch) {
    return {
      ok: false,
      errorCode: 'invalid_url',
      reason: locale === 'en' ? 'URL must start with http://.' : '地址必须包含显式 http:// 协议前缀。',
    };
  }
  const scheme = `${schemeMatch[1].toLowerCase()}:`;
  if (scheme !== 'http:' && scheme !== 'https:') {
    return {
      ok: false,
      errorCode: 'scheme_blocked',
      reason: locale === 'en'
        ? `Blocked unsafe scheme "${scheme}".`
        : `已拦截不允许的协议 "${scheme}"。`,
    };
  }
  const schemeIdx = trimmed.indexOf('://');
  if (schemeIdx !== -1) {
    const after = trimmed.slice(schemeIdx + 3);
    const pathIdx = after.search(/[/?#]/);
    const authority = pathIdx === -1 ? after : after.slice(0, pathIdx);
    if (authority.includes('@')) {
      return {
        ok: false,
        errorCode: 'embedded_credentials_blocked',
        reason: locale === 'en'
          ? 'Embedded credentials (user:pass@) are blocked.'
          : '禁止在 URL 中嵌入账号密码（user:pass@）。',
      };
    }
    if (authority.includes('\\')) {
      return {
        ok: false,
        errorCode: 'invalid_url',
        reason: locale === 'en' ? 'Backslashes are forbidden in URL host.' : 'URL 主机部分不允许反斜杠。',
      };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      errorCode: 'invalid_url',
      reason: locale === 'en' ? 'Malformed URL syntax.' : 'URL 格式无效。',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      errorCode: 'embedded_credentials_blocked',
      reason: locale === 'en'
        ? 'Embedded credentials (user:pass@) are blocked.'
        : '禁止在 URL 中嵌入账号密码（user:pass@）。',
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (isBlockedMetadataHost(host)) {
    return {
      ok: false,
      errorCode: 'cloud_metadata_blocked',
      reason: locale === 'en'
        ? `Cloud metadata / link-local host "${host}" is unconditionally blocked.`
        : `云元数据或链路本地地址 "${host}" 始终被拦截。`,
    };
  }
  if (parsed.protocol === 'http:' && DEFAULT_LOCALHOST_HOSTS.has(host)) {
    return { ok: true, normalizedUrl: parsed.toString() };
  }

  const port = effectivePort(parsed.protocol as 'http:' | 'https:', parsed.port);
  for (const entry of allowlist) {
    const canonical = normalizeRendererAllowlistEntry(entry);
    if (!canonical) continue;
    const isWild = canonical.endsWith(':*');
    const expectedExact = `${parsed.protocol}//${host}:${port}`;
    const expectedWild = `${parsed.protocol}//${host}:*`;
    if (canonical === expectedExact || (isWild && canonical === expectedWild)) {
      return { ok: true, normalizedUrl: parsed.toString() };
    }
  }

  return {
    ok: false,
    errorCode: 'host_not_allowed',
    reason: locale === 'en'
      ? `Only http://localhost, 127.0.0.1, [::1] or explicitly allowlisted origins are permitted.`
      : '默认仅允许 http://localhost、127.0.0.1 或 [::1]，其他来源需加入显式白名单。',
  };
}

/** Locally redacts secrets + cookies before inserting any snippet into the Agent prompt. */
export function redactLocalBrowserPromptText(raw: string): { text: string; redactionCount: number } {
  if (!raw) return { text: '', redactionCount: 0 };
  const base = redactSensitiveText(raw);
  let count = base.redactionCount;
  let text = base.text;
  text = text.replace(COOKIE_VALUE_RE, (_m, prefix: string) => {
    count += 1;
    return `${prefix}${REDACTED_PLACEHOLDER}`;
  });
  text = text.replace(COOKIE_KV_RE, (_m, prefix: string) => {
    count += 1;
    return `${prefix}${REDACTED_PLACEHOLDER}`;
  });
  return { text, redactionCount: count };
}

function redactDisplayUrl(rawUrl: string): { text: string; redactionCount: number } {
  let count = 0;
  let out = rawUrl.trim();
  try {
    const parsed = new URL(out);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      count += 1;
    }
    const pairs = Array.from(parsed.searchParams.entries());
    let changed = false;
    const rebuilt = new URLSearchParams();
    for (const [k, v] of pairs) {
      if (SENSITIVE_QUERY_RE.test(k) && v !== REDACTED_PLACEHOLDER) {
        rebuilt.append(k, REDACTED_PLACEHOLDER);
        count += 1;
        changed = true;
      } else {
        const inner = redactLocalBrowserPromptText(v);
        if (inner.redactionCount > 0) {
          count += inner.redactionCount;
          changed = true;
        }
        rebuilt.append(k, inner.text);
      }
    }
    if (changed) {
      const qs = rebuilt.toString().replace(/%5BREDACTED%5D/gi, REDACTED_PLACEHOLDER);
      out = `${parsed.origin}${parsed.pathname}${qs ? `?${qs}` : ''}`;
    } else {
      out = parsed.toString();
    }
  } catch {
    // Keep best-effort redacted string.
  }
  const pass = redactLocalBrowserPromptText(out);
  return { text: pass.text, redactionCount: count + pass.redactionCount };
}

function truncateUtf8Safe(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (utf8ByteLength(text) <= maxBytes) return { text, truncated: false };
  const suffix = '\n…';
  const budget = Math.max(0, maxBytes - utf8ByteLength(suffix));
  let used = 0;
  let cut = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    let step = 1;
    let bytes = 1;
    if (code <= 0x7f) {
      bytes = 1;
    } else if (code <= 0x7ff) {
      bytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        step = 2;
        bytes = 4;
      } else {
        bytes = 3;
      }
    } else {
      bytes = 3;
    }
    if (used + bytes > budget) break;
    used += bytes;
    i += step;
    cut = i;
  }
  const markerIdx = text.lastIndexOf(REDACTED_PLACEHOLDER, cut);
  if (markerIdx !== -1 && markerIdx + REDACTED_PLACEHOLDER.length > cut) {
    cut = markerIdx;
  }
  return { text: `${text.slice(0, cut).trimEnd()}${suffix}`, truncated: true };
}

/**
 * Builds the locally redacted `<= 4096` UTF-8 byte Agent diagnostic prompt payload
 * ready for `requestWorkbenchPrefill({ prompt, source: 'local-browser-errors' })`.
 */
export function buildBrowserErrorsPrefillPayload(
  snapshot: LocalBrowserSnapshotView,
  locale: LocalBrowserDrawerLocale = 'zh',
  maxBytes = LOCAL_BROWSER_DRAWER_PROMPT_MAX_BYTES,
): LocalBrowserAgentPromptPayload {
  const safeMaxBytes = Math.min(LOCAL_BROWSER_DRAWER_PROMPT_MAX_BYTES, Math.max(256, Math.trunc(maxBytes)));
  const urlRes = redactDisplayUrl(snapshot.finalUrl || snapshot.url);
  const titleRes = redactLocalBrowserPromptText(snapshot.title || '');
  let extraRedactions = urlRes.redactionCount + titleRes.redactionCount;

  const consoleErrors = snapshot.consoleEntries.filter((e) => e.level === 'error');
  const consoleWarns = snapshot.consoleEntries.filter((e) => e.level === 'warn');
  const errorCount = consoleErrors.length + snapshot.networkErrors.length;
  const warningCount = consoleWarns.length;

  const networkLines = snapshot.networkErrors.slice(0, 10).map((item) => {
    const u = redactDisplayUrl(item.url);
    const detail = redactLocalBrowserPromptText(item.errorText || item.statusText || '');
    extraRedactions += u.redactionCount + detail.redactionCount;
    const statusLabel = item.status !== null ? `HTTP ${item.status}` : 'NET_ERR';
    return `- [${item.method} ${statusLabel}] ${u.text}${detail.text ? ` — ${detail.text}` : ''}`;
  });

  const consoleLines = [...consoleErrors, ...consoleWarns].slice(0, 12).map((item) => {
    const msg = redactLocalBrowserPromptText(item.message);
    const src = item.source ? redactDisplayUrl(item.source) : { text: '', redactionCount: 0 };
    extraRedactions += msg.redactionCount + src.redactionCount;
    const loc = src.text ? ` (${src.text}${item.line !== undefined ? `:${item.line}` : ''})` : '';
    return `- [${item.level.toUpperCase()}] ${msg.text.slice(0, 260)}${loc}`;
  });

  const domRes = redactLocalBrowserPromptText((snapshot.domTextSummary || '').trim());
  extraRedactions += domRes.redactionCount;
  const totalRedactions = Math.max(snapshot.redactionCount || 0, extraRedactions);

  const statusTag = `HTTP ${snapshot.httpStatus}${snapshot.httpStatusText ? ` ${snapshot.httpStatusText}` : ''}`;
  const chipLabel = errorCount > 0
    ? `${statusTag} · ${errorCount} err${warningCount > 0 ? ` · ${warningCount} warn` : ''}`
    : `${statusTag} · snapshot`;

  const redactionNote = totalRedactions > 0
    ? (locale === 'en'
      ? ` (${totalRedactions} sensitive ${totalRedactions === 1 ? 'item' : 'items'} locally redacted)`
      : `（已本地脱敏 ${totalRedactions} 处敏感信息）`)
    : '';

  const intro = locale === 'en'
    ? (errorCount > 0
      ? `Please diagnose local page errors from read-only co-browsing snapshot${redactionNote}:`
      : `Please inspect this local page snapshot context${redactionNote}:`)
    : (errorCount > 0
      ? `请帮我排查本地协同浏览快照中捕获的页面错误${redactionNote}：`
      : `请帮我分析该本地页面只读快照上下文${redactionNote}：`);

  const meta = [
    locale === 'en' ? `- URL: ${urlRes.text}` : `- 页面地址：${urlRes.text}`,
    locale === 'en'
      ? `- Status: ${statusTag}${titleRes.text ? ` · Title: ${titleRes.text}` : ''}`
      : `- 状态：${statusTag}${titleRes.text ? ` · 标题：${titleRes.text}` : ''}`,
    locale === 'en'
      ? `- Captured Diagnostics: ${snapshot.networkErrors.length} network error(s), ${consoleErrors.length} console error(s), ${consoleWarns.length} warning(s)`
      : `- 捕获诊断：网络错误 ${snapshot.networkErrors.length} 条、控制台错误 ${consoleErrors.length} 条、警告 ${consoleWarns.length} 条`,
  ].join('\n');

  const sections: string[] = [intro, meta];
  if (networkLines.length > 0) {
    sections.push(`${locale === 'en' ? '### Network Errors' : '### 网络请求异常'}\n${networkLines.join('\n')}`);
  }
  if (consoleLines.length > 0) {
    sections.push(`${locale === 'en' ? '### Console Errors & Warnings' : '### 控制台错误与警告'}\n${consoleLines.join('\n')}`);
  }

  let promptText = sections.join('\n\n');
  let truncated = false;

  if (domRes.text) {
    const domHeader = locale === 'en' ? '\n\n### Visible DOM Summary\n```text\n' : '\n\n### 可见 DOM 文本摘要\n```text\n';
    const domFooter = '\n```';
    const remaining = safeMaxBytes - utf8ByteLength(promptText) - utf8ByteLength(domHeader) - utf8ByteLength(domFooter);
    if (remaining >= 64) {
      const bounded = truncateUtf8Safe(domRes.text, remaining);
      promptText = `${promptText}${domHeader}${bounded.text}${domFooter}`;
      truncated = truncated || bounded.truncated;
    } else {
      truncated = true;
    }
  }

  if (utf8ByteLength(promptText) > safeMaxBytes) {
    const capped = truncateUtf8Safe(promptText, safeMaxBytes);
    promptText = capped.text;
    truncated = true;
  }

  return {
    kind: 'local-browser-errors',
    url: urlRes.text,
    httpStatus: snapshot.httpStatus,
    errorCount,
    warningCount,
    chipLabel,
    promptText,
    bytes: utf8ByteLength(promptText),
    truncated,
    redactionCount: totalRedactions,
  };
}

/** Convenience helper matching main-process `formatBrowserErrorsForAgentPrompt(snapshot, locale)`. */
export function formatBrowserErrorsForAgentPromptView(
  snapshot: LocalBrowserSnapshotView,
  locale: LocalBrowserDrawerLocale = 'zh',
): string {
  return buildBrowserErrorsPrefillPayload(snapshot, locale).promptText;
}

/* ============================================================================
 * 4. Runtime Bridge Resolution (Graceful Degradation Without Editing preload)
 * ========================================================================== */

type ElectronLocalBrowserCaptureBridgeFn = (
  input: LocalBrowserCaptureRequest,
) => Promise<LocalBrowserCaptureResponse>;

function resolveDefaultBrowserCaptureBridge(): ElectronLocalBrowserCaptureBridgeFn | null {
  if (typeof window === 'undefined') return null;
  const winRecord = window as unknown as Record<string, unknown>;
  const api = winRecord.electronAPI;
  if (!api || typeof api !== 'object') return null;
  const apiRec = api as Record<string, unknown>;
  const localAgent = apiRec.localAgent;
  if (localAgent && typeof localAgent === 'object') {
    const fn = (localAgent as Record<string, unknown>).captureBrowserSnapshot;
    if (typeof fn === 'function') {
      return fn as ElectronLocalBrowserCaptureBridgeFn;
    }
  }
  const topLevel = apiRec.captureBrowserSnapshot;
  if (typeof topLevel === 'function') {
    return topLevel as ElectronLocalBrowserCaptureBridgeFn;
  }
  return null;
}

function httpStatusTone(status: number): StatusTone {
  if (status >= 500) return 'danger';
  if (status >= 400) return 'warning';
  if (status >= 300) return 'info';
  if (status >= 200) return 'success';
  return 'neutral';
}

function consoleLevelTone(level: LocalBrowserConsoleLevelView): StatusTone {
  if (level === 'error') return 'danger';
  if (level === 'warn') return 'warning';
  return 'info';
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

const HEADING_INDENT_CLASSES: Readonly<Record<1 | 2 | 3 | 4 | 5 | 6, string>> = {
  1: 'pl-0',
  2: 'pl-3',
  3: 'pl-6',
  4: 'pl-9',
  5: 'pl-11',
  6: 'pl-12',
};

const COMPACT_TAB_BASE =
  'inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-xs font-medium whitespace-nowrap '
  + 'transition-colors duration-fast motion-reduce:transition-none '
  + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring';

const CHIP_BTN_BASE =
  'inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-0.5 '
  + 'font-mono text-xs text-fg-secondary hover:bg-subtle hover:text-fg-primary '
  + 'transition-colors duration-fast motion-reduce:transition-none '
  + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring';

/* ============================================================================
 * 5. LocalBrowserPreviewDrawer Component
 * ========================================================================== */

export function LocalBrowserPreviewDrawer({
  open,
  onOpenChange,
  initialUrl = 'http://localhost:5173',
  initialSnapshot = null,
  initialAllowlist = [],
  captureSnapshot,
  onDiagnoseErrors,
  locale: localeOverride,
  className,
}: LocalBrowserPreviewDrawerProps): React.ReactElement {
  const locale: LocalBrowserDrawerLocale = localeOverride ?? getRendererLocale();
  const copy = LOCAL_BROWSER_DRAWER_COPY[locale];

  const [urlInput, setUrlInput] = useState<string>(initialUrl);
  const [allowlist, setAllowlist] = useState<string[]>(() =>
    initialAllowlist
      .map((item) => normalizeRendererAllowlistEntry(item))
      .filter((item): item is string => item !== null),
  );
  const [allowlistOpen, setAllowlistOpen] = useState<boolean>(false);
  const [allowlistDraft, setAllowlistDraft] = useState<string>('');
  const [allowlistError, setAllowlistError] = useState<string | null>(null);

  const [snapshot, setSnapshot] = useState<LocalBrowserSnapshotView | null>(initialSnapshot);
  const [loading, setLoading] = useState<boolean>(false);
  const [captureError, setCaptureError] = useState<{ code?: string; message: string } | null>(null);
  const [activeTab, setActiveTab] = useState<LocalBrowserInspectorTab>('errors');
  const [errorFilter, setErrorFilter] = useState<LocalBrowserErrorFilter>('all');
  const [sentNotice, setSentNotice] = useState<boolean>(false);
  const [copiedNotice, setCopiedNotice] = useState<boolean>(false);

  const sentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (initialSnapshot !== undefined) {
      setSnapshot(initialSnapshot);
    }
  }, [initialSnapshot]);

  useEffect(() => () => {
    if (sentTimerRef.current) clearTimeout(sentTimerRef.current);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
  }, []);

  const urlPrecheck = useMemo(
    () => validateLocalBrowserInputUrl(urlInput, allowlist, locale),
    [urlInput, allowlist, locale],
  );

  const promptPayload = useMemo(
    () => (snapshot ? buildBrowserErrorsPrefillPayload(snapshot, locale) : null),
    [snapshot, locale],
  );

  const totalErrorCount = snapshot
    ? snapshot.networkErrors.length + snapshot.consoleEntries.filter((e) => e.level === 'error').length
    : 0;
  const totalWarningCount = snapshot
    ? snapshot.consoleEntries.filter((e) => e.level === 'warn').length
    : 0;
  const totalDiagnosticEntries = snapshot
    ? snapshot.networkErrors.length + snapshot.consoleEntries.length
    : 0;

  const headerEntries = useMemo(
    () => (snapshot ? Object.entries(snapshot.responseHeaders).sort(([a], [b]) => a.localeCompare(b)) : []),
    [snapshot],
  );

  const filteredConsoleEntries = useMemo(() => {
    if (!snapshot) return [];
    if (errorFilter === 'all') return snapshot.consoleEntries;
    return snapshot.consoleEntries.filter((entry) => entry.level === errorFilter);
  }, [snapshot, errorFilter]);

  const visibleNetworkErrors = useMemo(() => {
    if (!snapshot) return [];
    if (errorFilter === 'warn') return [];
    return snapshot.networkErrors;
  }, [snapshot, errorFilter]);

  const executeCapture = useCallback(
    async (targetUrl: string): Promise<void> => {
      const check = validateLocalBrowserInputUrl(targetUrl, allowlist, locale);
      if (!check.ok) {
        setCaptureError({ code: check.errorCode, message: check.reason });
        return;
      }

      const bridgeFn = captureSnapshot ?? resolveDefaultBrowserCaptureBridge();
      if (!bridgeFn) {
        setCaptureError({ code: 'bridge_unavailable', message: copy.bridgeUnavailable });
        return;
      }

      setLoading(true);
      setCaptureError(null);
      try {
        const res = await bridgeFn({
          url: check.normalizedUrl,
          ...(allowlist.length > 0 ? { allowlist } : {}),
        });
        if (!res.ok) {
          setCaptureError({ code: res.errorCode, message: res.error });
          return;
        }
        setSnapshot(res.data);
        const errs = res.data.networkErrors.length
          + res.data.consoleEntries.filter((e) => e.level === 'error').length;
        setActiveTab(errs > 0 ? 'errors' : 'dom');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setCaptureError({ code: 'fetch_failed', message: msg });
      } finally {
        setLoading(false);
      }
    },
    [allowlist, captureSnapshot, copy.bridgeUnavailable, locale],
  );

  const handleSubmitUrl = useCallback(
    (event: React.FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      void executeCapture(urlInput);
    },
    [executeCapture, urlInput],
  );

  const handleQuickPort = useCallback(
    (port: number): void => {
      const nextUrl = `http://localhost:${port}`;
      setUrlInput(nextUrl);
      void executeCapture(nextUrl);
    },
    [executeCapture],
  );

  const handleAddAllowlist = useCallback((): void => {
    const normalized = normalizeRendererAllowlistEntry(allowlistDraft);
    if (!normalized) {
      setAllowlistError(copy.allowlistInvalid);
      return;
    }
    setAllowlist((prev) => (prev.includes(normalized) ? prev : [...prev, normalized]));
    setAllowlistDraft('');
    setAllowlistError(null);
  }, [allowlistDraft, copy.allowlistInvalid]);

  const handleRemoveAllowlist = useCallback((entry: string): void => {
    setAllowlist((prev) => prev.filter((item) => item !== entry));
  }, []);

  const handleDiagnoseErrors = useCallback((): void => {
    if (!promptPayload) return;
    if (typeof onDiagnoseErrors === 'function') {
      onDiagnoseErrors(promptPayload);
    } else {
      requestWorkbenchPrefill({
        prompt: promptPayload.promptText,
        source: promptPayload.kind,
      });
    }
    setSentNotice(true);
    if (sentTimerRef.current) clearTimeout(sentTimerRef.current);
    sentTimerRef.current = setTimeout(() => setSentNotice(false), 3200);
  }, [onDiagnoseErrors, promptPayload]);

  const handleCopyPrompt = useCallback((): void => {
    if (!promptPayload) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(promptPayload.promptText).catch(() => {});
    }
    setCopiedNotice(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopiedNotice(false), 2400);
  }, [promptPayload]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-testid="local-browser-preview-drawer"
        className={cn(
          'max-w-2xl bg-elevated text-fg-primary border-l border-border-default',
          className,
        )}
      >
        {/* ── Drawer Header ──────────────────────────────────────────────── */}
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle bg-header px-4 py-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Globe className="size-4 shrink-0 text-info" aria-hidden="true" />
              <DialogTitle className="text-base font-semibold text-fg-primary">
                {copy.title}
              </DialogTitle>
              <Badge
                tone={allowlist.length > 0 ? 'warning' : 'success'}
                size="sm"
                data-testid="local-browser-guard-badge"
              >
                <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                <span>
                  {allowlist.length > 0
                    ? copy.guardAllowlistBadge(allowlist.length)
                    : copy.guardLocalhostBadge}
                </span>
              </Badge>
            </div>
            <DialogDescription className="text-xs text-fg-muted">
              {copy.description}
            </DialogDescription>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loading || !urlPrecheck.ok}
              aria-label={copy.refreshLabel}
              title={copy.refreshLabel}
              data-testid="local-browser-refresh-btn"
              onClick={() => void executeCapture(snapshot?.finalUrl ?? urlInput)}
              className="transition-colors duration-fast motion-reduce:transition-none"
            >
              <RefreshCw
                className={cn('size-3.5', loading && 'animate-spin motion-reduce:animate-none')}
                aria-hidden="true"
              />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={copy.closeLabel}
              title={copy.closeLabel}
              data-testid="local-browser-close-btn"
              onClick={() => onOpenChange(false)}
              className="transition-colors duration-fast motion-reduce:transition-none"
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </header>

        {/* ── URL Bar, Quick Local Ports & Allowlist Controls ────────────── */}
        <section className="shrink-0 space-y-2.5 border-b border-border-subtle bg-surface px-4 py-3">
          <form onSubmit={handleSubmitUrl} className="flex items-center gap-2">
            <label htmlFor="local-browser-url-input" className="sr-only">
              {copy.urlInputLabel}
            </label>
            <div className="relative min-w-0 flex-1">
              <Input
                id="local-browser-url-input"
                type="text"
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (captureError) setCaptureError(null);
                }}
                placeholder={copy.urlPlaceholder}
                spellCheck={false}
                autoComplete="off"
                data-testid="local-browser-url-input"
                className="font-mono text-xs bg-input text-fg-primary"
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={loading || !urlPrecheck.ok}
              data-testid="local-browser-capture-btn"
              className="shrink-0 transition-colors duration-fast motion-reduce:transition-none"
            >
              <RefreshCw
                className={cn('size-3.5', loading && 'animate-spin motion-reduce:animate-none')}
                aria-hidden="true"
              />
              <span>{loading ? copy.capturingBtn : copy.captureBtn}</span>
            </Button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-fg-muted">{copy.quickPortsLabel}:</span>
              {LOCAL_BROWSER_QUICK_PORTS.map((port) => (
                <button
                  key={port}
                  type="button"
                  data-testid={`local-browser-port-${port}`}
                  onClick={() => handleQuickPort(port)}
                  className={CHIP_BTN_BASE}
                >
                  :{port}
                </button>
              ))}
            </div>

            <button
              type="button"
              aria-expanded={allowlistOpen}
              data-testid="local-browser-allowlist-toggle"
              onClick={() => setAllowlistOpen((prev) => !prev)}
              className={cn(
                CHIP_BTN_BASE,
                allowlistOpen && 'bg-subtle text-fg-primary border-border-strong',
              )}
            >
              <Lock className="size-3 shrink-0" aria-hidden="true" />
              <span>{copy.allowlistToggle(allowlist.length)}</span>
            </button>
          </div>

          {!urlPrecheck.ok && urlInput.trim().length > 0 ? (
            <div
              role="alert"
              data-testid="local-browser-precheck-alert"
              className="flex items-start gap-2 rounded-control border border-border-default bg-danger-soft px-3 py-2 text-xs text-danger"
            >
              <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium">{copy.precheckBlockedTitle}</p>
                <p className="text-fg-secondary">{urlPrecheck.reason}</p>
              </div>
            </div>
          ) : null}

          {captureError ? (
            <div
              role="alert"
              data-testid="local-browser-capture-error"
              className="flex items-start gap-2 rounded-control border border-border-default bg-danger-soft px-3 py-2 text-xs text-danger"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium">{copy.captureFailedTitle}</p>
                <p className="font-mono text-fg-secondary break-all">{captureError.message}</p>
              </div>
            </div>
          ) : null}

          {allowlistOpen ? (
            <div
              data-testid="local-browser-allowlist-panel"
              className="space-y-2 rounded-control border border-border-default bg-card p-3"
            >
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-fg-primary">{copy.allowlistTitle}</p>
                <p className="text-xs text-fg-muted">{copy.allowlistHint}</p>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="text"
                  value={allowlistDraft}
                  onChange={(e) => {
                    setAllowlistDraft(e.target.value);
                    if (allowlistError) setAllowlistError(null);
                  }}
                  placeholder={copy.allowlistPlaceholder}
                  spellCheck={false}
                  data-testid="local-browser-allowlist-input"
                  className="font-mono text-xs bg-input text-fg-primary"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="local-browser-allowlist-add-btn"
                  onClick={handleAddAllowlist}
                  className="shrink-0 transition-colors duration-fast motion-reduce:transition-none"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>{copy.allowlistAddBtn}</span>
                </Button>
              </div>
              {allowlistError ? (
                <p className="text-xs text-danger" role="alert" data-testid="local-browser-allowlist-error">
                  {allowlistError}
                </p>
              ) : null}
              {allowlist.length === 0 ? (
                <p className="text-xs text-fg-muted">{copy.allowlistEmpty}</p>
              ) : (
                <ul className="flex flex-wrap gap-1.5" data-testid="local-browser-allowlist-list">
                  {allowlist.map((entry) => (
                    <li
                      key={entry}
                      className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-0.5 font-mono text-xs text-fg-primary"
                    >
                      <span>{entry}</span>
                      <button
                        type="button"
                        aria-label={copy.allowlistRemoveAria(entry)}
                        onClick={() => handleRemoveAllowlist(entry)}
                        className="rounded-sm p-0.5 text-fg-muted hover:bg-subtle hover:text-danger transition-colors duration-fast motion-reduce:transition-none"
                      >
                        <Trash2 className="size-3" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </section>

        {/* ── Main Content Area ──────────────────────────────────────────── */}
        {!snapshot ? (
          <div
            data-testid="local-browser-empty-state"
            className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-12 text-center"
          >
            <div className="flex size-10 items-center justify-center rounded-card border border-border-subtle bg-card text-fg-muted">
              <Globe className="size-5" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium text-fg-primary">{copy.emptyStateTitle}</p>
            <p className="max-w-md text-xs text-fg-muted">{copy.emptyStateSubtitle}</p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* ── Snapshot Telemetry Strip ───────────────────────────────── */}
            <div
              data-testid="local-browser-snapshot-meta"
              className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border-subtle bg-panel px-4 py-2 text-xs"
            >
              <Badge
                tone={httpStatusTone(snapshot.httpStatus)}
                size="sm"
                data-testid="local-browser-http-status"
              >
                <span className="font-mono tabular-nums">
                  {snapshot.httpStatus}
                  {snapshot.httpStatusText ? ` ${snapshot.httpStatusText}` : ''}
                </span>
              </Badge>

              <Badge tone="neutral" size="sm">
                <span className="font-mono tabular-nums">{formatByteSize(snapshot.bodyBytes)}</span>
              </Badge>

              <Badge tone="neutral" size="sm">
                <span className="font-mono tabular-nums">{snapshot.durationMs} ms</span>
              </Badge>

              <Badge
                tone={snapshot.matchSource === 'explicit_allowlist' ? 'warning' : 'info'}
                size="sm"
              >
                {snapshot.matchSource === 'explicit_allowlist'
                  ? copy.matchAllowlist
                  : copy.matchLocalhost}
              </Badge>

              {snapshot.bodyTruncated ? (
                <Badge tone="warning" size="sm" data-testid="local-browser-truncated-badge">
                  {copy.bodyTruncatedBadge}
                </Badge>
              ) : null}

              {snapshot.redactionCount > 0 ? (
                <Badge tone="success" size="sm" data-testid="local-browser-redaction-badge">
                  <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                  <span>{copy.redactedBadge(snapshot.redactionCount)}</span>
                </Badge>
              ) : null}
            </div>

            {/* ── Diagnose Local Page Errors CTA Bar ─────────────────────── */}
            <div
              data-testid="local-browser-diagnose-bar"
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-card px-4 py-2.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
                {totalErrorCount > 0 ? (
                  <AlertTriangle className="size-4 shrink-0 text-danger" aria-hidden="true" />
                ) : (
                  <Sparkles className="size-4 shrink-0 text-info" aria-hidden="true" />
                )}
                <span className="min-w-0 truncate font-medium text-fg-primary">
                  {totalErrorCount > 0
                    ? copy.diagnoseSummaryErrors(totalErrorCount, totalWarningCount)
                    : copy.diagnoseSummaryClean}
                </span>
                {promptPayload ? (
                  <span
                    className="shrink-0 rounded-sm bg-subtle px-1.5 py-0.5 font-mono text-xs text-fg-muted tabular-nums"
                    data-testid="local-browser-prompt-bytes"
                  >
                    {formatByteSize(promptPayload.bytes)}
                  </span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {sentNotice ? (
                  <span
                    role="status"
                    aria-live="polite"
                    data-testid="local-browser-sent-feedback"
                    className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success"
                  >
                    <Check className="size-3 shrink-0" aria-hidden="true" />
                    <span>{copy.sentFeedback}</span>
                  </span>
                ) : null}

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={copy.copyPromptLabel}
                  title={copy.copyPromptLabel}
                  data-testid="local-browser-copy-prompt-btn"
                  onClick={handleCopyPrompt}
                  className="transition-colors duration-fast motion-reduce:transition-none"
                >
                  {copiedNotice ? (
                    <>
                      <Check className="size-3.5 text-success" aria-hidden="true" />
                      <span className="text-xs text-success">{copy.copiedFeedback}</span>
                    </>
                  ) : (
                    <Copy className="size-3.5" aria-hidden="true" />
                  )}
                </Button>

                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="local-browser-diagnose-btn"
                  onClick={handleDiagnoseErrors}
                  className="transition-colors duration-fast motion-reduce:transition-none"
                >
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  <span>
                    {totalErrorCount > 0 ? copy.diagnoseCtaErrors : copy.diagnoseCtaSummary}
                  </span>
                </Button>
              </div>
            </div>

            {/* ── Inspector Tablist ──────────────────────────────────────── */}
            <div
              role="tablist"
              aria-label={copy.tablistAria}
              className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border-subtle bg-surface px-4 py-1.5"
            >
              {(
                [
                  {
                    id: 'errors' as const,
                    label: copy.tabErrors(totalDiagnosticEntries),
                    Icon: Terminal,
                  },
                  {
                    id: 'dom' as const,
                    label: copy.tabDom,
                    Icon: FileText,
                  },
                  {
                    id: 'controls' as const,
                    label: copy.tabControls(snapshot.interactiveControls.length),
                    Icon: MousePointerClick,
                  },
                  {
                    id: 'headers' as const,
                    label: copy.tabHeaders(headerEntries.length),
                    Icon: Code2,
                  },
                ]
              ).map(({ id, label, Icon }) => {
                const selected = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`local-browser-tab-${id}`}
                    aria-selected={selected}
                    aria-controls={`local-browser-panel-${id}`}
                    data-testid={`local-browser-tab-${id}`}
                    onClick={() => setActiveTab(id)}
                    className={cn(
                      COMPACT_TAB_BASE,
                      selected
                        ? 'bg-accent text-accent-fg'
                        : 'text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                    )}
                  >
                    <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {/* ── Tab Panels ─────────────────────────────────────────────── */}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {activeTab === 'errors' ? (
                <div
                  role="tabpanel"
                  id="local-browser-panel-errors"
                  aria-labelledby="local-browser-tab-errors"
                  data-testid="local-browser-panel-errors"
                  className="space-y-4"
                >
                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        { id: 'all' as const, label: copy.filterAll },
                        { id: 'error' as const, label: copy.filterErrors },
                        { id: 'warn' as const, label: copy.filterWarnings },
                      ]
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`local-browser-filter-${item.id}`}
                        onClick={() => setErrorFilter(item.id)}
                        className={cn(
                          CHIP_BTN_BASE,
                          errorFilter === item.id && 'bg-accent text-accent-fg border-border-strong',
                        )}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  {totalDiagnosticEntries === 0 ? (
                    <div
                      data-testid="local-browser-no-errors"
                      className="rounded-card border border-border-subtle bg-card px-4 py-6 text-center text-xs text-fg-muted"
                    >
                      {copy.noErrorsEmpty}
                    </div>
                  ) : visibleNetworkErrors.length === 0 && filteredConsoleEntries.length === 0 ? (
                    <div className="rounded-card border border-border-subtle bg-card px-4 py-6 text-center text-xs text-fg-muted">
                      {copy.noFilteredEntries}
                    </div>
                  ) : (
                    <>
                      {visibleNetworkErrors.length > 0 ? (
                        <section className="space-y-2">
                          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg-secondary">
                            <Network className="size-3.5 text-danger" aria-hidden="true" />
                            <span>{copy.networkErrorsHeading}</span>
                          </h3>
                          <ul className="space-y-2" data-testid="local-browser-network-errors-list">
                            {visibleNetworkErrors.map((entry, idx) => (
                              <li
                                key={`${entry.url}-${idx}`}
                                className="rounded-control border border-border-default bg-danger-soft px-3 py-2 text-xs"
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge tone="danger" size="sm">
                                    <span className="font-mono tabular-nums">
                                      {entry.method} {entry.status ?? 'ERR'}
                                    </span>
                                  </Badge>
                                  <span className="min-w-0 flex-1 break-all font-mono text-fg-primary">
                                    {entry.url}
                                  </span>
                                  {entry.durationMs !== undefined ? (
                                    <span className="font-mono text-fg-muted tabular-nums">
                                      {entry.durationMs} ms
                                    </span>
                                  ) : null}
                                </div>
                                {entry.errorText ? (
                                  <p className="mt-1 font-mono text-danger break-words">
                                    {entry.errorText}
                                  </p>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        </section>
                      ) : null}

                      {filteredConsoleEntries.length > 0 ? (
                        <section className="space-y-2">
                          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg-secondary">
                            <Terminal className="size-3.5 text-warning" aria-hidden="true" />
                            <span>{copy.consoleEntriesHeading}</span>
                          </h3>
                          <ul className="space-y-2" data-testid="local-browser-console-list">
                            {filteredConsoleEntries.map((entry, idx) => (
                              <li
                                key={`${entry.timestamp}-${idx}`}
                                className="rounded-control border border-border-default bg-card px-3 py-2 text-xs"
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge tone={consoleLevelTone(entry.level)} size="sm">
                                    {entry.level.toUpperCase()}
                                  </Badge>
                                  {entry.source ? (
                                    <span className="truncate font-mono text-fg-muted">
                                      {entry.source}
                                      {entry.line !== undefined ? `:${entry.line}` : ''}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="mt-1 font-mono text-fg-primary whitespace-pre-wrap break-words">
                                  {entry.message}
                                </p>
                                {entry.stack ? (
                                  <pre className="mt-1.5 max-h-32 overflow-auto rounded-code border border-border-subtle bg-subtle p-2 font-mono text-xs text-fg-secondary whitespace-pre-wrap break-words">
                                    {entry.stack}
                                  </pre>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        </section>
                      ) : null}
                    </>
                  )}
                </div>
              ) : null}

              {activeTab === 'dom' ? (
                <div
                  role="tabpanel"
                  id="local-browser-panel-dom"
                  aria-labelledby="local-browser-tab-dom"
                  data-testid="local-browser-panel-dom"
                  className="space-y-4"
                >
                  <section className="space-y-1.5 rounded-card border border-border-subtle bg-card p-3">
                    <p className="text-xs text-fg-muted">{copy.domTitleLabel}</p>
                    <p className="text-sm font-semibold text-fg-primary" data-testid="local-browser-doc-title">
                      {snapshot.title || copy.domUntitled}
                    </p>
                    {snapshot.metaDescription ? (
                      <p className="text-xs text-fg-secondary">{snapshot.metaDescription}</p>
                    ) : null}
                    <p className="pt-1 font-mono text-xs text-fg-muted break-all">
                      {snapshot.finalUrl}
                    </p>
                    <p className="text-xs text-fg-muted tabular-nums">
                      {copy.domMetaStats(
                        snapshot.htmlMeta.scriptCount,
                        snapshot.htmlMeta.stylesheetCount,
                        snapshot.htmlMeta.formCount,
                        snapshot.htmlMeta.linkCount,
                      )}
                    </p>
                  </section>

                  <section className="space-y-2">
                    <h3 className="text-xs font-semibold text-fg-secondary">
                      {copy.domHeadingsHeading}
                    </h3>
                    {snapshot.headings.length === 0 ? (
                      <p className="text-xs text-fg-muted">{copy.domHeadingsEmpty}</p>
                    ) : (
                      <ul
                        className="space-y-1 rounded-card border border-border-subtle bg-card p-3"
                        data-testid="local-browser-headings-list"
                      >
                        {snapshot.headings.map((h, idx) => (
                          <li
                            key={`${h.level}-${idx}`}
                            className={cn(
                              'flex items-baseline gap-2 text-xs',
                              HEADING_INDENT_CLASSES[h.level],
                            )}
                          >
                            <span className="shrink-0 rounded-sm bg-subtle px-1 py-0.5 font-mono text-xs text-fg-muted">
                              H{h.level}
                            </span>
                            <span className="min-w-0 break-words text-fg-primary">{h.text}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold text-fg-secondary">
                        {copy.domTextHeading}
                      </h3>
                      {snapshot.domTextTruncated ? (
                        <Badge tone="warning" size="sm">
                          {copy.domTextTruncatedNote}
                        </Badge>
                      ) : null}
                    </div>
                    {snapshot.domTextSummary ? (
                      <pre
                        data-testid="local-browser-dom-text"
                        className="max-h-72 overflow-auto rounded-code border border-border-subtle bg-card p-3 font-mono text-xs text-fg-secondary whitespace-pre-wrap break-words"
                      >
                        {snapshot.domTextSummary}
                      </pre>
                    ) : (
                      <p className="text-xs text-fg-muted">{copy.domTextEmpty}</p>
                    )}
                  </section>
                </div>
              ) : null}

              {activeTab === 'controls' ? (
                <div
                  role="tabpanel"
                  id="local-browser-panel-controls"
                  aria-labelledby="local-browser-tab-controls"
                  data-testid="local-browser-panel-controls"
                  className="space-y-2"
                >
                  {snapshot.interactiveControls.length === 0 ? (
                    <div className="rounded-card border border-border-subtle bg-card px-4 py-6 text-center text-xs text-fg-muted">
                      {copy.controlsEmpty}
                    </div>
                  ) : (
                    <ul className="space-y-1.5" data-testid="local-browser-controls-list">
                      {snapshot.interactiveControls.map((ctrl, idx) => (
                        <li
                          key={`${ctrl.tag}-${ctrl.id ?? ctrl.name ?? idx}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border-subtle bg-card px-3 py-2 text-xs"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <Badge tone="info" size="sm">
                              <span className="font-mono">
                                {ctrl.tag}
                                {ctrl.type ? `[${ctrl.type}]` : ''}
                              </span>
                            </Badge>
                            <span className="min-w-0 truncate font-medium text-fg-primary">
                              {ctrl.label}
                            </span>
                            {ctrl.disabled ? (
                              <Badge tone="neutral" size="sm">
                                {copy.controlsDisabledBadge}
                              </Badge>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5 font-mono text-xs text-fg-muted">
                            {ctrl.name ? <span>name={ctrl.name}</span> : null}
                            {ctrl.id ? <span>#{ctrl.id}</span> : null}
                            {ctrl.href ? (
                              <span className="max-w-44 truncate" title={ctrl.href}>
                                {ctrl.href}
                              </span>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}

              {activeTab === 'headers' ? (
                <div
                  role="tabpanel"
                  id="local-browser-panel-headers"
                  aria-labelledby="local-browser-tab-headers"
                  data-testid="local-browser-panel-headers"
                  className="space-y-4"
                >
                  <section className="space-y-2">
                    <h3 className="text-xs font-semibold text-fg-secondary">
                      {copy.headersHeading}
                    </h3>
                    <p className="text-xs text-fg-muted">{copy.headersPrivacyNote}</p>
                    {headerEntries.length === 0 ? (
                      <div className="rounded-card border border-border-subtle bg-card px-4 py-5 text-center text-xs text-fg-muted">
                        {copy.headersEmpty}
                      </div>
                    ) : (
                      <dl
                        className="divide-y divide-border-subtle rounded-card border border-border-subtle bg-card"
                        data-testid="local-browser-headers-list"
                      >
                        {headerEntries.map(([name, val]) => (
                          <div key={name} className="grid grid-cols-3 gap-2 px-3 py-2 text-xs">
                            <dt className="truncate font-mono font-medium text-fg-secondary">
                              {name}
                            </dt>
                            <dd className="col-span-2 font-mono text-fg-primary break-all">
                              {val}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </section>

                  <Separator />

                  <section className="space-y-1.5 rounded-card border border-border-subtle bg-card p-3 text-xs text-fg-secondary">
                    <p className="font-semibold text-fg-primary">{copy.guardPolicyHeading}</p>
                    <p>{copy.guardRedirectsLabel(snapshot.redirectsFollowed)}</p>
                    <p>{copy.guardBodyCapLabel}</p>
                  </section>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </SheetContent>
    </Dialog>
  );
}

export default LocalBrowserPreviewDrawer;
