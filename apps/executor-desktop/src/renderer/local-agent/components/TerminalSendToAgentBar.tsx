/**
 * Compact terminal-to-Agent bridge bar for `TerminalSessionPane`.
 *
 * Capabilities:
 *  - **Send Last Error / Tail to Agent**: scans recent terminal scrollback
 *    (preferring the latest command block) via local `detectErrorSnippet` from
 *    `smart-error-detector.ts`, locally redacts secrets, and falls back to a
 *    sanitized recent tail when no structured error pattern matches.
 *  - **Quote Selection to Agent**: captures active selection inside the
 *    terminal output `<pre>` (or controlled `selectionText`), locally redacts
 *    secrets, strips ANSI escape codes, and strictly bounds the payload <= 4 KB.
 *  - Self-contained bilingual ZH/EN copy via `getRendererLocale()`, semantic
 *    design tokens (light & dark AA contrast), targeted `transition-colors` only,
 *    full `motion-reduce` and keyboard accessibility.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Quote,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { Badge, cn, type StatusTone } from '../../ui';
import { requestWorkbenchPrefill } from '../../components/shell/desktop-workstation-events';
import {
  REDACTED_PLACEHOLDER,
  detectErrorSnippet,
  getCategoryLabel,
  redactSensitiveText,
  type DetectedErrorSnippet,
  type ErrorCategory,
} from '../../utils/smart-error-detector';
import { outputSelectionText } from '../terminal-clipboard';
import { utf8ByteLength } from '../git-hunk-parser';

export type TerminalSendBarLocale = 'zh' | 'en';
export type TerminalAgentPayloadKind = 'terminal-error' | 'terminal-tail' | 'terminal-selection';

/** Hard UTF-8 payload cap (4 KB) for terminal snippets/quotes sent to the Agent. */
export const TERMINAL_QUOTE_MAX_BYTES = 4 * 1024;
/** Maximum scrollback lines scanned when searching for the last terminal error. */
export const TERMINAL_TAIL_SCAN_MAX_LINES = 200;
/** Default tail lines extracted when no structured error is detected. */
export const TERMINAL_FALLBACK_TAIL_LINES = 40;

export interface TerminalLineLike {
  id?: string;
  text: string;
  kind?: 'input' | 'output' | 'system';
}

export interface TerminalAgentPayload {
  kind: TerminalAgentPayloadKind;
  /** Compact chip label describing the attached terminal context. */
  chipLabel: string;
  /** Ready-to-insert markdown prompt bounded strictly <= maxBytes (default 4 KB). */
  promptText: string;
  /** Sanitized, ANSI-stripped inner snippet text bounded <= maxBytes. */
  snippet: string;
  /** Exact UTF-8 byte length of `promptText`. */
  bytes: number;
  truncated: boolean;
  redactionCount: number;
  /** Structured detection metadata when `kind === 'terminal-error'`, else `null`. */
  detection: DetectedErrorSnippet | null;
}

export interface ExtractTerminalOptions {
  locale?: TerminalSendBarLocale;
  tabLabel?: string;
  maxBytes?: number;
  maxScanLines?: number;
  fallbackTailLines?: number;
}

export interface BuildTerminalSelectionOptions {
  locale?: TerminalSendBarLocale;
  tabLabel?: string;
  maxBytes?: number;
}

export interface TerminalSendToAgentBarProps {
  /** Active terminal scrollback lines from `TerminalSessionPane`. */
  lines: readonly TerminalLineLike[];
  /** Optional ref to the terminal `<pre>` output container so only output selections are read. */
  outputRef?: React.RefObject<HTMLElement | null>;
  /** Optional controlled selection text override (e.g. for tests or custom selection hooks). */
  selectionText?: string | null;
  /** Optional terminal tab label included in chip metadata (e.g. `Terminal 1`). */
  tabLabel?: string;
  /**
   * Callback invoked when user clicks Send Last Error / Tail or Quote Selection.
   * Defaults to `requestWorkbenchPrefill({ prompt: payload.promptText, source: payload.kind })`.
   */
  onSendToAgent?: (payload: TerminalAgentPayload) => void;
  /** Disable actions (e.g. terminal bridge unavailable). */
  disabled?: boolean;
  /** Optional locale override; defaults to `getRendererLocale()`. */
  locale?: TerminalSendBarLocale;
  className?: string;
}

export interface TerminalSendToAgentTexts {
  readonly toolbarAria: string;
  readonly idleLabel: string;
  readonly tailReadyLabel: (lineCount: number) => string;
  readonly sendLastErrorLabel: string;
  readonly sendLastErrorTitle: string;
  readonly sendTailLabel: string;
  readonly sendTailTitle: string;
  readonly quoteSelectionLabel: string;
  readonly quoteSelectionTitle: string;
  readonly quoteSelectionEmptyTitle: string;
  readonly redactedBadge: (count: number) => string;
  readonly sentFeedback: (chipLabel: string) => string;
  readonly truncatedCapBadge: string;
}

export const TERMINAL_SEND_TO_AGENT_TEXTS: Readonly<
  Record<TerminalSendBarLocale, TerminalSendToAgentTexts>
> = {
  zh: {
    toolbarAria: '终端输出发送给 Agent 工具栏',
    idleLabel: '终端桥接就绪',
    tailReadyLabel: (lineCount: number) => `最近 ${lineCount} 行输出可发送`,
    sendLastErrorLabel: '发送最近报错给 Agent',
    sendLastErrorTitle: '自动提取最近报错堆栈（本地脱敏）并发送给 Agent',
    sendTailLabel: '发送尾部输出给 Agent',
    sendTailTitle: '提取终端尾部最近输出（本地脱敏，≤4 KB）发送给 Agent',
    quoteSelectionLabel: '引用选区给 Agent',
    quoteSelectionTitle: '将当前终端选中内容（本地脱敏，≤4 KB）引用给 Agent',
    quoteSelectionEmptyTitle: '先在终端输出区选中文本后再引用',
    redactedBadge: (count: number) => `已脱敏 ${count} 处`,
    sentFeedback: (chipLabel: string) => `已发送 ${chipLabel}`,
    truncatedCapBadge: '≤4 KB',
  },
  en: {
    toolbarAria: 'Send terminal output to Agent toolbar',
    idleLabel: 'Terminal Agent bridge ready',
    tailReadyLabel: (lineCount: number) => `${lineCount} recent lines ready`,
    sendLastErrorLabel: 'Send Last Error to Agent',
    sendLastErrorTitle: 'Extract the latest detected terminal error (locally redacted) for Agent',
    sendTailLabel: 'Send Tail to Agent',
    sendTailTitle: 'Send recent terminal tail output (locally redacted, <= 4 KB) to Agent',
    quoteSelectionLabel: 'Quote Selection to Agent',
    quoteSelectionTitle: 'Quote selected terminal output (locally redacted, <= 4 KB) to Agent',
    quoteSelectionEmptyTitle: 'Select text in terminal output first',
    redactedBadge: (count: number) => `${count} redacted`,
    sentFeedback: (chipLabel: string) => `Sent ${chipLabel}`,
    truncatedCapBadge: '<= 4 KB',
  },
};

const CATEGORY_TONE_MAP: Readonly<Record<ErrorCategory, StatusTone>> = {
  k8s: 'danger',
  oom_exit: 'danger',
  http_5xx: 'danger',
  database: 'danger',
  network: 'warning',
  runtime_stack: 'warning',
  typescript: 'info',
};

// ANSI OSC / CSI / single-ESC sequences and NUL bytes.
const ANSI_OSC_RE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const ANSI_CSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_SINGLE_RE = /\u001b[@-Z\\-_]/g;

/** Removes ANSI escape codes & NUL bytes and normalizes line endings to LF. */
export function stripTerminalControlSequences(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return '';
  return text
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_SINGLE_RE, '')
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n');
}

function clampMaxBytes(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return TERMINAL_QUOTE_MAX_BYTES;
  return Math.min(TERMINAL_QUOTE_MAX_BYTES, Math.max(256, Math.floor(raw)));
}

/**
 * Truncates `text` from the end so `utf8ByteLength(result) <= maxBytes`,
 * never splitting surrogate pairs or `[REDACTED]` placeholders.
 */
export function truncateUtf8Head(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean; bytes: number } {
  const initialBytes = utf8ByteLength(text);
  if (initialBytes <= maxBytes) {
    return { text, truncated: false, bytes: initialBytes };
  }
  const suffix = '\n…';
  const suffixBytes = utf8ByteLength(suffix);
  const budget = Math.max(0, maxBytes - suffixBytes);

  let used = 0;
  let cut = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    let step = 1;
    let charBytes = 1;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        step = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else {
      charBytes = 3;
    }
    if (used + charBytes > budget) break;
    used += charBytes;
    i += step;
    cut = i;
  }

  // Never split a `[REDACTED]` placeholder in half.
  const markerStart = text.lastIndexOf(REDACTED_PLACEHOLDER, cut);
  if (markerStart !== -1 && markerStart + REDACTED_PLACEHOLDER.length > cut) {
    cut = markerStart;
  }

  const out = `${text.slice(0, cut).trimEnd()}${suffix}`;
  return { text: out, truncated: true, bytes: utf8ByteLength(out) };
}

/**
 * Truncates `text` from the start (preserving the most recent tail) so
 * `utf8ByteLength(result) <= maxBytes`, without splitting surrogate pairs or `[REDACTED]`.
 */
export function truncateUtf8Tail(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean; bytes: number } {
  const initialBytes = utf8ByteLength(text);
  if (initialBytes <= maxBytes) {
    return { text, truncated: false, bytes: initialBytes };
  }
  const prefix = '…\n';
  const prefixBytes = utf8ByteLength(prefix);
  const budget = Math.max(0, maxBytes - prefixBytes);

  let used = 0;
  let start = text.length;
  for (let i = text.length - 1; i >= 0; ) {
    const code = text.charCodeAt(i);
    let step = 1;
    let charBytes = 1;
    if (code >= 0xdc00 && code <= 0xdfff && i - 1 >= 0) {
      const prev = text.charCodeAt(i - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) {
        step = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else {
      charBytes = 3;
    }
    if (used + charBytes > budget) break;
    used += charBytes;
    i -= step;
    start = i + 1;
  }

  // Prefer advancing to the next newline when it does not discard >35% of the tail.
  const nextNewline = text.indexOf('\n', start);
  if (nextNewline !== -1 && nextNewline - start < (text.length - start) * 0.35) {
    start = nextNewline + 1;
  }

  // Never start inside a `[REDACTED]` placeholder.
  const markerStart = text.lastIndexOf(REDACTED_PLACEHOLDER, start);
  if (markerStart !== -1 && markerStart < start && markerStart + REDACTED_PLACEHOLDER.length > start) {
    start = markerStart + REDACTED_PLACEHOLDER.length;
  }

  const out = `${prefix}${text.slice(start).trimStart()}`;
  return { text: out, truncated: true, bytes: utf8ByteLength(out) };
}

function isCommandBoundary(line: TerminalLineLike, cleanedText: string): boolean {
  if (cleanedText === '^C') return false;
  if (line.kind === 'input') return true;
  return /^\$\s+\S/.test(cleanedText);
}

function sanitizeTabLabel(tabLabel?: string): string {
  if (typeof tabLabel !== 'string') return '';
  return stripTerminalControlSequences(tabLabel).replace(/\s+/g, ' ').trim().slice(0, 40);
}

function formatByteLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Extracts either the latest structured error (via `smart-error-detector.ts`) or
 * a locally-redacted terminal tail from scrollback lines, bounded strictly <= 4 KB.
 */
export function extractTerminalErrorOrTail(
  lines: readonly TerminalLineLike[] | null | undefined,
  options: ExtractTerminalOptions = {},
): TerminalAgentPayload | null {
  if (!Array.isArray(lines) || lines.length === 0) return null;

  const locale: TerminalSendBarLocale = options.locale ?? 'zh';
  const maxBytes = clampMaxBytes(options.maxBytes);
  const maxScanLines = Math.max(
    10,
    Math.min(500, Math.floor(options.maxScanLines ?? TERMINAL_TAIL_SCAN_MAX_LINES)),
  );
  const fallbackTailLines = Math.max(
    5,
    Math.min(120, Math.floor(options.fallbackTailLines ?? TERMINAL_FALLBACK_TAIL_LINES)),
  );
  const cleanTab = sanitizeTabLabel(options.tabLabel);

  const recentSlice = lines.length > maxScanLines
    ? lines.slice(lines.length - maxScanLines)
    : lines;

  const cleanedEntries: Array<{ raw: TerminalLineLike; text: string }> = [];
  for (const entry of recentSlice) {
    if (!entry || typeof entry.text !== 'string') continue;
    const cleaned = stripTerminalControlSequences(entry.text);
    cleanedEntries.push({ raw: entry, text: cleaned });
  }
  while (cleanedEntries.length > 0 && cleanedEntries[cleanedEntries.length - 1].text.trim() === '') {
    cleanedEntries.pop();
  }
  if (cleanedEntries.length === 0) return null;

  // Locate the latest command boundary so we prefer errors from the newest command.
  let lastCmdIndex = -1;
  for (let i = cleanedEntries.length - 1; i >= 0; i -= 1) {
    if (isCommandBoundary(cleanedEntries[i].raw, cleanedEntries[i].text.trim())) {
      lastCmdIndex = i;
      break;
    }
  }

  const lastCmdText = lastCmdIndex >= 0
    ? cleanedEntries.slice(lastCmdIndex).map((item) => item.text).join('\n').trim()
    : '';
  const tailWindowText = cleanedEntries
    .slice(Math.max(0, cleanedEntries.length - 80))
    .map((item) => item.text)
    .join('\n')
    .trim();
  const fullWindowText = cleanedEntries.map((item) => item.text).join('\n').trim();

  const detectOptions = { maxSnippetLength: 2400 };
  const detection =
    (lastCmdText ? detectErrorSnippet(lastCmdText, detectOptions) : null)
    ?? detectErrorSnippet(tailWindowText, detectOptions)
    ?? (fullWindowText !== tailWindowText ? detectErrorSnippet(fullWindowText, detectOptions) : null);

  if (detection) {
    const categoryLabel = getCategoryLabel(detection.category, locale);
    const tabPrefix = cleanTab ? `${cleanTab} · ` : '';
    const chipLabel = `${tabPrefix}${categoryLabel}`;
    const redactionNoteZh = detection.redactionCount > 0
      ? `（已在本地脱敏 ${detection.redactionCount} 处敏感信息）`
      : '';
    const redactionNoteEn = detection.redactionCount > 0
      ? ` (${detection.redactionCount} sensitive ${detection.redactionCount === 1 ? 'item' : 'items'} locally redacted)`
      : '';

    const lead = locale === 'en'
      ? `Please diagnose this terminal [${categoryLabel}] error${cleanTab ? ` from ${cleanTab}` : ''}${redactionNoteEn}:\nRoot cause -> Verification checks -> Minimal fix:`
      : `请帮我诊断以下终端【${categoryLabel}】报错${cleanTab ? `（来源：${cleanTab}）` : ''}${redactionNoteZh}：\n请按「根因分析 → 验证命令 → 最小修复方案」输出：`;
    const fenceOpen = '\n```text\n';
    const fenceClose = '\n```';
    const overhead = utf8ByteLength(`${lead}${fenceOpen}${fenceClose}`);
    const innerBudget = Math.max(16, maxBytes - overhead);
    const boundedSnippet = truncateUtf8Tail(detection.sanitizedSnippet, innerBudget);
    const rawPrompt = `${lead}${fenceOpen}${boundedSnippet.text}${fenceClose}`;
    const finalPrompt = utf8ByteLength(rawPrompt) <= maxBytes
      ? rawPrompt
      : truncateUtf8Head(rawPrompt, maxBytes).text;

    return {
      kind: 'terminal-error',
      chipLabel,
      promptText: finalPrompt,
      snippet: boundedSnippet.text,
      bytes: utf8ByteLength(finalPrompt),
      truncated: boundedSnippet.truncated || finalPrompt !== rawPrompt,
      redactionCount: detection.redactionCount,
      detection,
    };
  }

  // Fallback: extract sanitized tail lines from the latest command or recent output.
  const fallbackEntries = lastCmdIndex >= 0 && cleanedEntries.length - lastCmdIndex <= fallbackTailLines
    ? cleanedEntries.slice(lastCmdIndex)
    : cleanedEntries.slice(Math.max(0, cleanedEntries.length - fallbackTailLines));
  const rawTail = fallbackEntries.map((item) => item.text).join('\n').trim();
  if (!rawTail) return null;

  const redacted = redactSensitiveText(rawTail);
  const lineCount = redacted.text.split('\n').length;
  const chipLabel = cleanTab
    ? `${cleanTab} · ${locale === 'en' ? `${lineCount}L tail` : `尾部 ${lineCount} 行`}`
    : locale === 'en'
      ? `Terminal tail · ${lineCount}L`
      : `终端尾部 · ${lineCount} 行`;
  const redactionNoteZh = redacted.redactionCount > 0
    ? `（已本地脱敏 ${redacted.redactionCount} 处敏感信息）`
    : '';
  const redactionNoteEn = redacted.redactionCount > 0
    ? ` (${redacted.redactionCount} sensitive ${redacted.redactionCount === 1 ? 'item' : 'items'} locally redacted)`
    : '';

  const lead = locale === 'en'
    ? `Terminal tail context \`${chipLabel}\`${redactionNoteEn}:`
    : `请结合以下终端尾部输出 \`${chipLabel}\`${redactionNoteZh}：`;
  const fenceOpen = '\n```text\n';
  const fenceClose = '\n```';
  const overhead = utf8ByteLength(`${lead}${fenceOpen}${fenceClose}`);
  const innerBudget = Math.max(16, maxBytes - overhead);
  const boundedSnippet = truncateUtf8Tail(redacted.text, innerBudget);
  const rawPrompt = `${lead}${fenceOpen}${boundedSnippet.text}${fenceClose}`;
  const finalPrompt = utf8ByteLength(rawPrompt) <= maxBytes
    ? rawPrompt
    : truncateUtf8Head(rawPrompt, maxBytes).text;

  return {
    kind: 'terminal-tail',
    chipLabel,
    promptText: finalPrompt,
    snippet: boundedSnippet.text,
    bytes: utf8ByteLength(finalPrompt),
    truncated: boundedSnippet.truncated || finalPrompt !== rawPrompt,
    redactionCount: redacted.redactionCount,
    detection: null,
  };
}

/**
 * Sanitizes and bounds selected terminal text strictly <= 4 KB UTF-8 bytes
 * for attaching to the Agent composer.
 */
export function buildTerminalSelectionQuote(
  rawSelection: string | null | undefined,
  options: BuildTerminalSelectionOptions = {},
): TerminalAgentPayload | null {
  if (typeof rawSelection !== 'string') return null;
  const cleaned = stripTerminalControlSequences(rawSelection).trim();
  if (!cleaned) return null;

  const locale: TerminalSendBarLocale = options.locale ?? 'zh';
  const maxBytes = clampMaxBytes(options.maxBytes);
  const cleanTab = sanitizeTabLabel(options.tabLabel);

  const redacted = redactSensitiveText(cleaned);
  const lineCount = redacted.text.split('\n').length;
  const chipLabel = cleanTab
    ? `${cleanTab} · ${locale === 'en' ? `${lineCount}L sel` : `选区 ${lineCount} 行`}`
    : locale === 'en'
      ? `Terminal selection · ${lineCount}L`
      : `终端选区 · ${lineCount} 行`;
  const redactionNoteZh = redacted.redactionCount > 0
    ? `（已本地脱敏 ${redacted.redactionCount} 处敏感信息）`
    : '';
  const redactionNoteEn = redacted.redactionCount > 0
    ? ` (${redacted.redactionCount} sensitive ${redacted.redactionCount === 1 ? 'item' : 'items'} locally redacted)`
    : '';

  const lead = locale === 'en'
    ? `Quoted terminal output \`${chipLabel}\`${redactionNoteEn}:`
    : `引用终端选中输出 \`${chipLabel}\`${redactionNoteZh}：`;
  const fenceOpen = '\n```text\n';
  const fenceClose = '\n```';
  const overhead = utf8ByteLength(`${lead}${fenceOpen}${fenceClose}`);
  const innerBudget = Math.max(16, maxBytes - overhead);
  const boundedSnippet = truncateUtf8Head(redacted.text, innerBudget);
  const rawPrompt = `${lead}${fenceOpen}${boundedSnippet.text}${fenceClose}`;
  const finalPrompt = utf8ByteLength(rawPrompt) <= maxBytes
    ? rawPrompt
    : truncateUtf8Head(rawPrompt, maxBytes).text;

  return {
    kind: 'terminal-selection',
    chipLabel,
    promptText: finalPrompt,
    snippet: boundedSnippet.text,
    bytes: utf8ByteLength(finalPrompt),
    truncated: boundedSnippet.truncated || finalPrompt !== rawPrompt,
    redactionCount: redacted.redactionCount,
    detection: null,
  };
}

const STRIP_BTN_BASE = [
  'inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-2 text-ui-xs font-medium leading-none',
  'transition-colors duration-fast ease-standard motion-reduce:transition-none select-none cursor-pointer',
  'disabled:pointer-events-none disabled:opacity-45',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-panel',
].join(' ');

export function TerminalSendToAgentBar({
  lines,
  outputRef,
  selectionText,
  tabLabel,
  onSendToAgent,
  disabled = false,
  locale,
  className,
}: TerminalSendToAgentBarProps): React.JSX.Element {
  const resolvedLocale: TerminalSendBarLocale = locale ?? getRendererLocale();
  const copy = TERMINAL_SEND_TO_AGENT_TEXTS[resolvedLocale];

  const [trackedSelection, setTrackedSelection] = useState('');
  const [sentChip, setSentChip] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const readLiveSelection = useCallback((): string => {
    if (typeof selectionText === 'string') return selectionText;
    if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return '';
    try {
      return outputSelectionText(window.getSelection(), outputRef?.current ?? null);
    } catch {
      return '';
    }
  }, [outputRef, selectionText]);

  useEffect(() => {
    if (typeof selectionText === 'string') return undefined;
    if (typeof document === 'undefined') return undefined;
    const syncSelection = (): void => {
      const next = readLiveSelection();
      setTrackedSelection((prev) => (prev === next ? prev : next));
    };
    document.addEventListener('selectionchange', syncSelection);
    return () => {
      document.removeEventListener('selectionchange', syncSelection);
    };
  }, [readLiveSelection, selectionText]);

  const errorOrTailPreview = useMemo(
    () => extractTerminalErrorOrTail(lines, { locale: resolvedLocale, tabLabel }),
    [lines, resolvedLocale, tabLabel],
  );

  const activeSelection = typeof selectionText === 'string' ? selectionText : trackedSelection;
  const trimmedSelection = activeSelection.trim();
  const selectionBytes = trimmedSelection ? utf8ByteLength(trimmedSelection) : 0;
  const hasSelection = trimmedSelection.length > 0;
  const selectionExceedsCap = selectionBytes > TERMINAL_QUOTE_MAX_BYTES;

  const dispatchPayload = useCallback((payload: TerminalAgentPayload | null): void => {
    if (!payload) return;
    if (typeof onSendToAgent === 'function') {
      onSendToAgent(payload);
    } else {
      requestWorkbenchPrefill({
        prompt: payload.promptText,
        source: payload.kind,
      });
    }
    setSentChip(payload.chipLabel);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (mountedRef.current) setSentChip(null);
    }, 2600);
  }, [onSendToAgent]);

  const handleSendErrorOrTail = useCallback((): void => {
    if (disabled || !errorOrTailPreview) return;
    dispatchPayload(errorOrTailPreview);
  }, [disabled, dispatchPayload, errorOrTailPreview]);

  const handleQuoteSelection = useCallback((): void => {
    if (disabled) return;
    const live = readLiveSelection();
    const candidate = live.trim() ? live : activeSelection;
    const payload = buildTerminalSelectionQuote(candidate, {
      locale: resolvedLocale,
      tabLabel,
    });
    dispatchPayload(payload);
  }, [activeSelection, disabled, dispatchPayload, readLiveSelection, resolvedLocale, tabLabel]);

  const detection = errorOrTailPreview?.detection ?? null;
  const categoryTone: StatusTone = detection ? CATEGORY_TONE_MAP[detection.category] : 'neutral';
  const categoryLabel = detection ? getCategoryLabel(detection.category, resolvedLocale) : null;
  const canSendTail = !disabled && errorOrTailPreview !== null;
  const canQuoteSelection = !disabled && hasSelection;

  return (
    <div
      role="toolbar"
      aria-label={copy.toolbarAria}
      data-testid="terminal-send-to-agent-bar"
      data-mode={detection ? 'error' : errorOrTailPreview ? 'tail' : 'empty'}
      data-has-selection={String(hasSelection)}
      className={cn(
        'flex h-7 shrink-0 flex-nowrap items-center justify-between gap-2 border-t border-border-subtle bg-sidebar/60 px-2.5 text-ui-xs text-fg-secondary',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {detection && categoryLabel ? (
          <>
            <AlertTriangle
              className={cn(
                'size-3.5 shrink-0',
                categoryTone === 'danger' ? 'text-danger' : categoryTone === 'warning' ? 'text-warning' : 'text-info',
              )}
              aria-hidden="true"
            />
            <Badge
              tone={categoryTone}
              size="sm"
              data-testid="terminal-detected-error-badge"
            >
              {categoryLabel}
            </Badge>
            <span
              className="min-w-0 truncate font-mono text-ui-xs text-fg-primary"
              title={detection.headline}
              data-testid="terminal-detected-error-headline"
            >
              {detection.headline}
            </span>
          </>
        ) : (
          <>
            <Terminal className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
            <span className="min-w-0 truncate text-fg-muted">
              {lines.length > 0 ? copy.tailReadyLabel(lines.length) : copy.idleLabel}
            </span>
          </>
        )}

        {errorOrTailPreview && errorOrTailPreview.redactionCount > 0 ? (
          <Badge
            tone="success"
            size="sm"
            data-testid="terminal-redaction-badge"
          >
            <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
            <span>{copy.redactedBadge(errorOrTailPreview.redactionCount)}</span>
          </Badge>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
        {sentChip ? (
          <span
            role="status"
            aria-live="polite"
            data-testid="terminal-send-feedback"
            className="inline-flex max-w-44 items-center gap-1 rounded-pill bg-success-soft px-2 py-0.5 font-mono text-ui-xs font-medium text-success"
            title={copy.sentFeedback(sentChip)}
          >
            <Check className="size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{copy.sentFeedback(sentChip)}</span>
          </span>
        ) : null}

        <button
          type="button"
          disabled={!canSendTail}
          title={detection ? copy.sendLastErrorTitle : copy.sendTailTitle}
          aria-label={detection ? copy.sendLastErrorLabel : copy.sendTailLabel}
          data-testid="terminal-send-error-btn"
          onClick={handleSendErrorOrTail}
          className={cn(
            STRIP_BTN_BASE,
            detection
              ? 'border border-warning/40 bg-warning-soft text-warning hover:bg-warning-soft/80'
              : 'border border-border-default bg-elevated text-fg-primary hover:bg-subtle',
          )}
        >
          {detection ? (
            <Sparkles className="size-3" aria-hidden="true" />
          ) : (
            <Send className="size-3" aria-hidden="true" />
          )}
          <span>{detection ? copy.sendLastErrorLabel : copy.sendTailLabel}</span>
        </button>

        <button
          type="button"
          disabled={!canQuoteSelection}
          title={hasSelection ? copy.quoteSelectionTitle : copy.quoteSelectionEmptyTitle}
          aria-label={copy.quoteSelectionLabel}
          data-testid="terminal-quote-selection-btn"
          onMouseDown={(event) => {
            // Preserve terminal <pre> selection across pointer press before onClick reads it.
            event.preventDefault();
          }}
          onClick={handleQuoteSelection}
          className={cn(
            STRIP_BTN_BASE,
            'border border-border-default bg-elevated text-fg-primary hover:bg-subtle',
          )}
        >
          <Quote className="size-3 text-info" aria-hidden="true" />
          <span>{copy.quoteSelectionLabel}</span>
          {hasSelection ? (
            <span
              className="rounded bg-subtle px-1 py-0 font-mono text-ui-xs text-fg-muted tabular-nums"
              data-testid="terminal-selection-size"
            >
              {selectionExceedsCap ? copy.truncatedCapBadge : formatByteLabel(selectionBytes)}
            </span>
          ) : null}
        </button>
      </div>
    </div>
  );
}

export default TerminalSendToAgentBar;
