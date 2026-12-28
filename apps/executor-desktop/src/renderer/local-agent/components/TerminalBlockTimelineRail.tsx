// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1096 > 900、TerminalBlockTimelineRail@L674 函数体 566 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * OSC 133 Command-Block Timeline Rail for `TerminalSessionPane`.
 *
 * Inspired by R14 + R9 command-block execution UX:
 *  - Visualizes Wave 57's OSC 133 `TerminalCommandBlock[]` snapshots (`seq`,
 *    locally redacted command text, semantic exit-code pill: `0` green /
 *    non-zero red / running pulse, duration badge, and collapsible locally
 *    redacted output preview).
 *  - Pure renderer module: types mirror `main/local-agent/terminal-block-index.ts`
 *    and `electron-api.d.ts` `TerminalCommandBlockView` 1:1 with zero `main/`
 *    imports.
 *  - Filter toggle (`All | Failed only`), full keyboard navigation across
 *    blocks (`ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Space`/`Escape`),
 *    and 1-click **"Diagnose Failed Command"** dispatching a locally redacted
 *    `<= 4096` UTF-8 byte prompt via `onDiagnoseBlock` or `requestWorkbenchPrefill`.
 *  - Bilingual ZH/EN via `getRendererLocale()`, semantic Tailwind v4 tokens
 *    (Light/Dark AA), targeted GPU transitions + `motion-reduce:transition-none`.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  XCircle,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { Badge, cn } from '../../ui';
import { requestWorkbenchPrefill } from '../../components/shell/desktop-workstation-events';
import {
  REDACTED_PLACEHOLDER,
  redactSensitiveText,
} from '../../utils/smart-error-detector';
import { utf8ByteLength } from '../git-hunk-parser';

export const TERMINAL_BLOCK_PROMPT_MAX_BYTES = 4 * 1024;
export const TERMINAL_BLOCK_PREVIEW_MAX_BYTES = 4 * 1024;

export type TerminalCommandBlockStatus = 'running' | 'ok' | 'failed';
export type TerminalBlockRailLocale = 'zh' | 'en';
export type TerminalBlockFilter = 'all' | 'failed';

/**
 * 1:1 renderer mirror of Wave 57's `TerminalCommandBlock` (`terminal-block-index.ts`)
 * and `TerminalCommandBlockView` (`electron-api.d.ts`), with zero `main/` imports.
 */
export interface TerminalCommandBlockSnapshot {
  id: string;
  seq: number;
  command: string;
  outputPreview: string;
  exitCode: number | null;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  status: TerminalCommandBlockStatus;
  redactionCount: number;
  outputTruncated: boolean;
}

/**
 * 1:1 renderer mirror of Wave 57's `TerminalBlockAgentPayload`.
 */
export interface TerminalBlockDiagnosePayload {
  kind: 'terminal-block';
  blockId: string;
  seq: number;
  exitCode: number | null;
  status: TerminalCommandBlockStatus;
  chipLabel: string;
  promptText: string;
  bytes: number;
  truncated: boolean;
  redactionCount: number;
}

export interface BuildTerminalBlockPromptOptions {
  locale?: TerminalBlockRailLocale;
  tabLabel?: string;
  /** Hard UTF-8 byte ceiling (clamped to `[256, 4096]`, default 4096). */
  maxBytes?: number;
}

export interface SanitizedBlockDisplay {
  command: string;
  outputPreview: string;
  redactionCount: number;
  outputTruncated: boolean;
}

export interface TerminalBlockRailTexts {
  readonly railAria: string;
  readonly title: string;
  readonly filterGroupAria: string;
  readonly filterAll: string;
  readonly filterFailedOnly: string;
  readonly listboxAria: string;
  readonly countBadge: (count: number) => string;
  readonly failedCountBadge: (count: number) => string;
  readonly refreshAria: string;
  readonly diagnoseLatestButton: string;
  readonly diagnoseFailedButton: string;
  readonly diagnoseFailedTitle: string;
  readonly sendBlockButton: string;
  readonly sendBlockTitle: string;
  readonly runningPill: string;
  readonly okExitPill: (exitCode: number | null) => string;
  readonly failedExitPill: (exitCode: number | null) => string;
  readonly durationRunning: string;
  readonly redactedBadge: (count: number) => string;
  readonly previewTruncatedHint: string;
  readonly previewEmptyHint: string;
  readonly commandFallback: string;
  readonly expandPreviewAria: (seq: number) => string;
  readonly collapsePreviewAria: (seq: number) => string;
  readonly sentFeedback: (chipLabel: string) => string;
  readonly emptyAllTitle: string;
  readonly emptyAllHint: string;
  readonly emptyFailedTitle: string;
  readonly emptyFailedHint: string;
  readonly keyboardHint: string;
}

export const TERMINAL_BLOCK_RAIL_TEXTS: Readonly<
  Record<TerminalBlockRailLocale, TerminalBlockRailTexts>
> = {
  zh: {
    railAria: '终端命令块时间线侧轨',
    title: '命令块时间线',
    filterGroupAria: '筛选命令块状态',
    filterAll: '全部',
    filterFailedOnly: '仅失败',
    listboxAria: 'OSC 133 命令块列表',
    countBadge: (count: number) => `${count} 块`,
    failedCountBadge: (count: number) => `${count} 失败`,
    refreshAria: '刷新命令块列表',
    diagnoseLatestButton: '诊断失败命令',
    diagnoseFailedButton: '诊断失败命令',
    diagnoseFailedTitle: '将本地脱敏后的失败命令与输出（≤4 KB）发送给 Agent 诊断',
    sendBlockButton: '发送给 Agent',
    sendBlockTitle: '将本地脱敏后的命令块（≤4 KB）发送给 Agent',
    runningPill: '运行中',
    okExitPill: (exitCode: number | null) => (exitCode !== null ? `exit ${exitCode}` : 'exit 0'),
    failedExitPill: (exitCode: number | null) => (exitCode !== null ? `exit ${exitCode}` : '失败'),
    durationRunning: '运行中',
    redactedBadge: (count: number) => `已脱敏 ${count} 处`,
    previewTruncatedHint: '输出预览已截断至最近 4 KB（已本地脱敏）',
    previewEmptyHint: '该命令块暂无捕获输出',
    commandFallback: '（未捕获命令文本）',
    expandPreviewAria: (seq: number) => `展开命令块 #${seq} 的输出预览`,
    collapsePreviewAria: (seq: number) => `收起命令块 #${seq} 的输出预览`,
    sentFeedback: (chipLabel: string) => `已发送 ${chipLabel}`,
    emptyAllTitle: '尚未捕获命令块',
    emptyAllHint: '在终端执行命令后，OSC 133 时间线会自动记录每条命令的退出码、耗时与输出。',
    emptyFailedTitle: '当前没有失败的命令块',
    emptyFailedHint: '所有已记录命令均执行成功，可切换回「全部」查看完整时间线。',
    keyboardHint: '↑↓ 选择 · Enter 展开预览 · Esc 收起',
  },
  en: {
    railAria: 'Terminal Command-Block Timeline Rail',
    title: 'Command Blocks',
    filterGroupAria: 'Filter command blocks',
    filterAll: 'All',
    filterFailedOnly: 'Failed only',
    listboxAria: 'OSC 133 command blocks list',
    countBadge: (count: number) => `${count}`,
    failedCountBadge: (count: number) => `${count} failed`,
    refreshAria: 'Refresh command blocks',
    diagnoseLatestButton: 'Diagnose Failed Command',
    diagnoseFailedButton: 'Diagnose Failed Command',
    diagnoseFailedTitle: 'Send locally redacted failed command & output (<= 4 KB) to Agent for diagnosis',
    sendBlockButton: 'Send to Agent',
    sendBlockTitle: 'Send locally redacted command block (<= 4 KB) to Agent',
    runningPill: 'Running',
    okExitPill: (exitCode: number | null) => (exitCode !== null ? `exit ${exitCode}` : 'exit 0'),
    failedExitPill: (exitCode: number | null) => (exitCode !== null ? `exit ${exitCode}` : 'failed'),
    durationRunning: 'Running',
    redactedBadge: (count: number) => `${count} redacted`,
    previewTruncatedHint: 'Output preview truncated to latest 4 KB (locally redacted)',
    previewEmptyHint: 'No captured output for this command block',
    commandFallback: '(no command captured)',
    expandPreviewAria: (seq: number) => `Expand output preview for block #${seq}`,
    collapsePreviewAria: (seq: number) => `Collapse output preview for block #${seq}`,
    sentFeedback: (chipLabel: string) => `Sent ${chipLabel}`,
    emptyAllTitle: 'No command blocks yet',
    emptyAllHint: 'Run commands in the terminal and OSC 133 blocks will appear here with exit codes and durations.',
    emptyFailedTitle: 'No failed command blocks',
    emptyFailedHint: 'All captured commands succeeded. Switch to "All" to inspect the full timeline.',
    keyboardHint: '↑↓ Navigate · Enter Toggle preview · Esc Collapse',
  },
};

// ── ANSI Stripping, UTF-8 Truncation & Defense-in-Depth Redaction ────────────

const CODE_BEL = 0x07;
const CODE_TAB = 0x09;
const CODE_LF = 0x0a;
const CODE_CR = 0x0d;
const CODE_ESC = 0x1b;
const CODE_DEL = 0x7f;
const CODE_LBRACKET = 0x5b;
const CODE_RBRACKET = 0x5d;
const CODE_BACKSLASH = 0x5c;

/**
 * Strips ANSI CSI/OSC escape sequences and ASCII control characters via a
 * charCode state machine (zero control-char regexes, zero ReDoS risk).
 */
export function stripTerminalAnsi(input: string): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  let out = '';
  let state: 'text' | 'esc' | 'osc' | 'osc_esc' | 'csi' = 'text';

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (state === 'text') {
      if (code === CODE_ESC) {
        state = 'esc';
      } else if (code === CODE_CR) {
        if (i + 1 < input.length && input.charCodeAt(i + 1) === CODE_LF) {
          i += 1;
        }
        out += '\n';
      } else if (code === CODE_LF || code === CODE_TAB || (code >= 0x20 && code !== CODE_DEL)) {
        out += input[i];
      }
      continue;
    }

    if (state === 'esc') {
      if (code === CODE_LBRACKET) {
        state = 'csi';
      } else if (code === CODE_RBRACKET) {
        state = 'osc';
      } else {
        state = 'text';
      }
      continue;
    }

    if (state === 'csi') {
      if (code >= 0x40 && code <= 0x7e) {
        state = 'text';
      }
      continue;
    }

    if (state === 'osc') {
      if (code === CODE_BEL) {
        state = 'text';
      } else if (code === CODE_ESC) {
        state = 'osc_esc';
      }
      continue;
    }

    // osc_esc
    if (code === CODE_BACKSLASH) {
      state = 'text';
    } else if (code === CODE_BEL) {
      state = 'text';
    } else if (code !== CODE_ESC) {
      state = 'osc';
    }
  }
  return out;
}

function clampPromptByteBudget(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return TERMINAL_BLOCK_PROMPT_MAX_BYTES;
  }
  return Math.min(TERMINAL_BLOCK_PROMPT_MAX_BYTES, Math.max(256, Math.floor(raw)));
}

function sanitizeInlineLabel(raw: string | undefined, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  return stripTerminalAnsi(raw).replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

/** Truncates from the end while respecting UTF-16 surrogate pairs and `[REDACTED]` tokens. */
function truncateUtf8Head(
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
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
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
    i += step;
    cut = i;
  }

  const markerStart = text.lastIndexOf(REDACTED_PLACEHOLDER, cut);
  if (
    markerStart !== -1
    && markerStart < cut
    && markerStart + REDACTED_PLACEHOLDER.length > cut
  ) {
    cut = markerStart;
  }

  const out = `${text.slice(0, cut).trimEnd()}${suffix}`;
  return { text: out, truncated: true, bytes: utf8ByteLength(out) };
}

/** Truncates from the start (preserving newest CLI tail) while keeping `[REDACTED]` & UTF-8 intact. */
function truncateUtf8Tail(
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

  const nextNewline = text.indexOf('\n', start);
  if (nextNewline !== -1 && nextNewline - start < (text.length - start) * 0.35) {
    start = nextNewline + 1;
  }

  const markerStart = text.lastIndexOf(REDACTED_PLACEHOLDER, start);
  if (
    markerStart !== -1
    && markerStart < start
    && markerStart + REDACTED_PLACEHOLDER.length > start
  ) {
    start = markerStart + REDACTED_PLACEHOLDER.length;
  }

  const out = `${prefix}${text.slice(start).trimStart()}`;
  return { text: out, truncated: true, bytes: utf8ByteLength(out) };
}

/** Formats command block duration cleanly (`<1ms`, `42ms`, `1.4s`, `2m 15s`). */
export function formatBlockDuration(
  durationMs: number | null,
  locale: TerminalBlockRailLocale = 'en',
): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return locale === 'zh' ? '运行中' : 'Running';
  }
  if (durationMs < 1) return '<1ms';
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  const totalSeconds = durationMs / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const remSeconds = Math.round(totalSeconds % 60);
  return `${minutes}m ${remSeconds}s`;
}

/**
 * Defense-in-depth display sanitization: strips ANSI sequences and locally
 * redacts credentials in both `command` and `outputPreview` before rendering.
 */
export function sanitizeBlockForDisplay(
  block: TerminalCommandBlockSnapshot,
): SanitizedBlockDisplay {
  const cleanedCmd = stripTerminalAnsi(block.command ?? '').replace(/\s+/g, ' ').trim();
  const redactedCmd = redactSensitiveText(cleanedCmd);
  const boundedCmd = truncateUtf8Head(redactedCmd.text, 512).text;

  const cleanedOut = stripTerminalAnsi(block.outputPreview ?? '').trim();
  const redactedOut = redactSensitiveText(cleanedOut);
  const boundedOut = truncateUtf8Tail(redactedOut.text, TERMINAL_BLOCK_PREVIEW_MAX_BYTES);

  const reportedRedactions =
    typeof block.redactionCount === 'number' && Number.isFinite(block.redactionCount)
      ? Math.max(0, Math.floor(block.redactionCount))
      : 0;

  return {
    command: boundedCmd,
    outputPreview: boundedOut.text,
    redactionCount: Math.max(
      reportedRedactions,
      redactedCmd.redactionCount + redactedOut.redactionCount,
    ),
    outputTruncated: Boolean(block.outputTruncated) || boundedOut.truncated,
  };
}

/**
 * Builds a locally redacted, ANSI-stripped Agent diagnosis prompt strictly
 * bounded `<= 4096` UTF-8 bytes (1:1 contract with Wave 57 `buildTerminalBlockAgentPayload`).
 */
export function buildTerminalBlockDiagnosePayload(
  block: TerminalCommandBlockSnapshot,
  options: BuildTerminalBlockPromptOptions = {},
): TerminalBlockDiagnosePayload {
  const locale: TerminalBlockRailLocale = options.locale === 'en' ? 'en' : 'zh';
  const maxBytes = clampPromptByteBudget(options.maxBytes);
  const cleanTab = sanitizeInlineLabel(options.tabLabel, 40);

  const sanitized = sanitizeBlockForDisplay(block);
  const statusTag =
    block.status === 'failed'
      ? (block.exitCode !== null ? `exit ${block.exitCode}` : 'failed')
      : block.status === 'running'
        ? 'running'
        : (block.exitCode !== null ? `exit ${block.exitCode}` : 'ok');

  const durationStr =
    typeof block.durationMs === 'number' && Number.isFinite(block.durationMs)
      ? formatBlockDuration(block.durationMs, locale)
      : '';
  const tabSuffix = cleanTab ? ` (${cleanTab})` : '';
  const chipLabel = `block#${block.seq} · ${statusTag}${durationStr ? ` · ${durationStr}` : ''}`;

  const redactionNote =
    sanitized.redactionCount > 0
      ? (locale === 'en'
        ? ` (${sanitized.redactionCount} sensitive ${sanitized.redactionCount === 1 ? 'item' : 'items'} locally redacted)`
        : `（已本地脱敏 ${sanitized.redactionCount} 处敏感信息）`)
      : '';

  const headerLine =
    locale === 'en'
      ? (block.status === 'failed'
        ? `Please diagnose failed terminal command \`${chipLabel}\`${tabSuffix}${redactionNote}:`
        : `Terminal command block \`${chipLabel}\`${tabSuffix}${redactionNote}:`)
      : (block.status === 'failed'
        ? `请帮我排查失败的终端命令块 \`${chipLabel}\`${tabSuffix}${redactionNote}：`
        : `引用终端命令块 \`${chipLabel}\`${tabSuffix}${redactionNote}：`);

  const cmdSection = sanitized.command ? `\n$ ${sanitized.command}` : '';
  const fenceOpen = '\n```text\n';
  const fenceClose = '\n```';

  let promptText: string;
  let truncated = sanitized.outputTruncated;

  if (sanitized.outputPreview.length > 0) {
    const overhead = utf8ByteLength(`${headerLine}${cmdSection}${fenceOpen}${fenceClose}`);
    const bodyBudget = Math.max(16, maxBytes - overhead);
    const boundedBody = truncateUtf8Tail(sanitized.outputPreview, bodyBudget);
    truncated = truncated || boundedBody.truncated;
    const candidate = `${headerLine}${cmdSection}${fenceOpen}${boundedBody.text}${fenceClose}`;
    if (utf8ByteLength(candidate) <= maxBytes) {
      promptText = candidate;
    } else {
      const hardCapped = truncateUtf8Head(candidate, maxBytes);
      promptText = hardCapped.text;
      truncated = true;
    }
  } else {
    const emptyNote = locale === 'en' ? '\n(no captured output)' : '\n（无捕获输出）';
    const candidate = `${headerLine}${cmdSection}${emptyNote}`;
    if (utf8ByteLength(candidate) <= maxBytes) {
      promptText = candidate;
    } else {
      const hardCapped = truncateUtf8Head(candidate, maxBytes);
      promptText = hardCapped.text;
      truncated = true;
    }
  }

  return {
    kind: 'terminal-block',
    blockId: block.id,
    seq: block.seq,
    exitCode: block.exitCode,
    status: block.status,
    chipLabel,
    promptText,
    bytes: utf8ByteLength(promptText),
    truncated,
    redactionCount: sanitized.redactionCount,
  };
}

/** Filters and orders command blocks for rail display. */
export function filterTerminalBlocks(
  blocks: readonly TerminalCommandBlockSnapshot[],
  filter: TerminalBlockFilter,
  order: 'desc' | 'asc' = 'desc',
): TerminalCommandBlockSnapshot[] {
  const filtered =
    filter === 'failed'
      ? blocks.filter((block) => block.status === 'failed')
      : blocks.slice();
  if (order === 'desc') {
    return filtered.slice().sort((a, b) => b.seq - a.seq);
  }
  return filtered.slice().sort((a, b) => a.seq - b.seq);
}

/** Finds the most recent failed block (highest `seq` with `status === 'failed'`). */
export function findLatestFailedBlock(
  blocks: readonly TerminalCommandBlockSnapshot[],
): TerminalCommandBlockSnapshot | null {
  let latest: TerminalCommandBlockSnapshot | null = null;
  for (const block of blocks) {
    if (block.status === 'failed' && (!latest || block.seq > latest.seq)) {
      latest = block;
    }
  }
  return latest;
}

/** Clamped keyboard focus index helper for block timeline navigation. */
export function nextBlockSelectionIndex(current: number, key: string, count: number): number {
  if (count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') {
    if (current < 0) return 0;
    return Math.min(count - 1, current + 1);
  }
  if (key === 'ArrowUp') {
    if (current < 0) return count - 1;
    return Math.max(0, current - 1);
  }
  return Math.max(0, Math.min(count - 1, current));
}

function normalizeBlockSnapshots(raw: unknown): TerminalCommandBlockSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: TerminalCommandBlockSnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || typeof rec.seq !== 'number') continue;
    const status: TerminalCommandBlockStatus =
      rec.status === 'failed' || rec.status === 'running' ? rec.status : 'ok';
    out.push({
      id: rec.id,
      seq: rec.seq,
      command: typeof rec.command === 'string' ? rec.command : '',
      outputPreview: typeof rec.outputPreview === 'string' ? rec.outputPreview : '',
      exitCode: typeof rec.exitCode === 'number' && Number.isSafeInteger(rec.exitCode) ? rec.exitCode : null,
      startedAt: typeof rec.startedAt === 'number' ? rec.startedAt : 0,
      finishedAt: typeof rec.finishedAt === 'number' ? rec.finishedAt : null,
      durationMs: typeof rec.durationMs === 'number' ? rec.durationMs : null,
      status,
      redactionCount: typeof rec.redactionCount === 'number' ? rec.redactionCount : 0,
      outputTruncated: rec.outputTruncated === true,
    });
  }
  return out;
}

interface ElectronTerminalBlocksBridge {
  terminalBlocks?: (sessionId: string) => Promise<{ ok?: boolean; data?: unknown }>;
  localAgent?: {
    terminalBlocks?: (sessionId: string) => Promise<{ ok?: boolean; data?: unknown }>;
  };
}

function readTerminalBlocksBridge(): ((sessionId: string) => Promise<{ ok?: boolean; data?: unknown }>) | null {
  const g = globalThis as unknown as { electronAPI?: ElectronTerminalBlocksBridge };
  if (typeof g.electronAPI?.localAgent?.terminalBlocks === 'function') {
    return g.electronAPI.localAgent.terminalBlocks;
  }
  if (typeof g.electronAPI?.terminalBlocks === 'function') {
    return g.electronAPI.terminalBlocks;
  }
  return null;
}

// ── Component Props & Implementation ─────────────────────────────────────────

export interface TerminalBlockTimelineRailProps {
  /** OSC 133 command-block snapshots (`TerminalCommandBlock[]` / `TerminalCommandBlockView[]`). */
  blocks?: readonly TerminalCommandBlockSnapshot[];
  /** Optional terminal session ID used to pull blocks via bridge when `blocks` prop is omitted. */
  sessionId?: string;
  /** Optional active terminal tab label included in prompt headers (e.g. `Terminal 1`). */
  tabLabel?: string;
  /** Initial filter mode (`'all'` or `'failed'`). */
  defaultFilter?: TerminalBlockFilter;
  /** Timeline sort order (`'desc'` newest-first default, or `'asc'` chronological). */
  order?: 'desc' | 'asc';
  /**
   * Dispatched when user clicks **"Diagnose Failed Command"** (or Send to Agent).
   * Falls back to `requestWorkbenchPrefill({ prompt: payload.promptText, source: payload.kind })`.
   */
  onDiagnoseBlock?: (payload: TerminalBlockDiagnosePayload) => void;
  /** Optional callback when a block is selected / focused. */
  onSelectBlock?: (block: TerminalCommandBlockSnapshot) => void;
  /** Optional refresh callback (or triggers bridge reload when uncontrolled). */
  onRefreshBlocks?: () => void;
  /** Optional close callback triggered on `Escape` when no preview is expanded. */
  onClose?: () => void;
  /** Disable interactive dispatch actions. */
  disabled?: boolean;
  /** Optional locale override; defaults to `getRendererLocale()`. */
  locale?: TerminalBlockRailLocale;
  className?: string;
}

const RAIL_BTN_BASE =
  'inline-flex items-center justify-center gap-1 rounded-sm font-medium outline-none '
  + 'transition-[background-color,border-color,color,transform] duration-fast ease-standard '
  + 'motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-focus-ring '
  + 'disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none';

export function TerminalBlockTimelineRail({
  blocks: controlledBlocks,
  sessionId,
  tabLabel,
  defaultFilter = 'all',
  order = 'desc',
  onDiagnoseBlock,
  onSelectBlock,
  onRefreshBlocks,
  onClose,
  disabled = false,
  locale,
  className,
}: TerminalBlockTimelineRailProps): React.JSX.Element {
  const resolvedLocale: TerminalBlockRailLocale =
    locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = TERMINAL_BLOCK_RAIL_TEXTS[resolvedLocale];

  const isControlled = Array.isArray(controlledBlocks);
  const [internalBlocks, setInternalBlocks] = useState<TerminalCommandBlockSnapshot[]>(() =>
    isControlled ? normalizeBlockSnapshots(controlledBlocks) : [],
  );
  const [loading, setLoading] = useState(false);

  const [filter, setFilter] = useState<TerminalBlockFilter>(defaultFilter);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [expandedBlockIds, setExpandedBlockIds] = useState<ReadonlySet<string>>(() => new Set());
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

  const loadFromBridge = useCallback(async (): Promise<void> => {
    if (isControlled) {
      onRefreshBlocks?.();
      return;
    }
    const cleanSession = typeof sessionId === 'string' ? sessionId.trim() : '';
    const bridge = readTerminalBlocksBridge();
    if (!cleanSession || !bridge) return;
    setLoading(true);
    try {
      const result = await bridge(cleanSession);
      if (!mountedRef.current) return;
      if (result && result.ok !== false && Array.isArray(result.data)) {
        setInternalBlocks(normalizeBlockSnapshots(result.data));
      }
    } catch {
      /* keep previous blocks cleanly if bridge fails transiently */
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [isControlled, onRefreshBlocks, sessionId]);

  useEffect(() => {
    if (!isControlled && sessionId) {
      void loadFromBridge();
    }
  }, [isControlled, loadFromBridge, sessionId]);

  const allBlocks = useMemo<TerminalCommandBlockSnapshot[]>(
    () => (isControlled ? normalizeBlockSnapshots(controlledBlocks) : internalBlocks),
    [controlledBlocks, internalBlocks, isControlled],
  );

  const failedCount = useMemo(
    () => allBlocks.filter((block) => block.status === 'failed').length,
    [allBlocks],
  );

  const latestFailedBlock = useMemo(() => findLatestFailedBlock(allBlocks), [allBlocks]);

  const visibleBlocks = useMemo(
    () => filterTerminalBlocks(allBlocks, filter, order),
    [allBlocks, filter, order],
  );

  const clampedIndex =
    visibleBlocks.length === 0
      ? -1
      : Math.max(0, Math.min(visibleBlocks.length - 1, selectedIndex));

  const toggleExpand = useCallback((blockId: string): void => {
    setExpandedBlockIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) {
        next.delete(blockId);
      } else {
        next.add(blockId);
      }
      return next;
    });
  }, []);

  const dispatchBlockPrompt = useCallback(
    (block: TerminalCommandBlockSnapshot): void => {
      if (disabled) return;
      const payload = buildTerminalBlockDiagnosePayload(block, {
        locale: resolvedLocale,
        tabLabel,
        maxBytes: TERMINAL_BLOCK_PROMPT_MAX_BYTES,
      });
      if (typeof onDiagnoseBlock === 'function') {
        onDiagnoseBlock(payload);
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
    },
    [disabled, onDiagnoseBlock, resolvedLocale, tabLabel],
  );

  const handleRailKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>): void => {
      if (event.key === 'Escape') {
        if (expandedBlockIds.size > 0) {
          event.preventDefault();
          setExpandedBlockIds(new Set());
          return;
        }
        if (filter === 'failed') {
          event.preventDefault();
          setFilter('all');
          setSelectedIndex(0);
          return;
        }
        if (onClose) {
          event.preventDefault();
          onClose();
        }
        return;
      }

      if (
        event.key === 'ArrowDown'
        || event.key === 'ArrowUp'
        || event.key === 'Home'
        || event.key === 'End'
      ) {
        if (visibleBlocks.length === 0) return;
        event.preventDefault();
        const nextIdx = nextBlockSelectionIndex(clampedIndex, event.key, visibleBlocks.length);
        setSelectedIndex(nextIdx);
        const nextBlock = visibleBlocks[nextIdx];
        if (nextBlock) onSelectBlock?.(nextBlock);
        return;
      }

      const targetTag = (event.target as { tagName?: string } | null)?.tagName?.toUpperCase();
      if ((event.key === 'Enter' || event.key === ' ') && targetTag !== 'BUTTON') {
        const focused = clampedIndex >= 0 ? visibleBlocks[clampedIndex] : undefined;
        if (focused) {
          event.preventDefault();
          toggleExpand(focused.id);
          onSelectBlock?.(focused);
        }
      }
    },
    [
      clampedIndex,
      expandedBlockIds.size,
      filter,
      onClose,
      onSelectBlock,
      toggleExpand,
      visibleBlocks,
    ],
  );

  return (
    <aside
      role="region"
      aria-label={copy.railAria}
      data-testid="terminal-block-timeline-rail"
      data-filter={filter}
      data-total-blocks={allBlocks.length}
      data-failed-blocks={failedCount}
      tabIndex={0}
      onKeyDown={handleRailKeyDown}
      className={cn(
        'flex min-h-0 flex-col border-l border-border-subtle bg-panel text-fg-primary outline-none',
        'focus-visible:ring-2 focus-visible:ring-focus-ring',
        className,
      )}
    >
      {/* ── Header ── */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-header px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Terminal className="size-3.5 shrink-0 text-fg-secondary" aria-hidden="true" />
          <h3 className="truncate text-ui-xs font-semibold text-fg-primary">{copy.title}</h3>
          <Badge tone="neutral" size="sm" data-testid="terminal-blocks-total-badge">
            {copy.countBadge(allBlocks.length)}
          </Badge>
          {failedCount > 0 ? (
            <Badge tone="danger" size="sm" data-testid="terminal-blocks-failed-badge">
              {copy.failedCountBadge(failedCount)}
            </Badge>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {latestFailedBlock ? (
            <button
              type="button"
              disabled={disabled}
              title={copy.diagnoseFailedTitle}
              aria-label={copy.diagnoseLatestButton}
              data-testid="terminal-blocks-diagnose-latest-btn"
              onClick={() => {
                dispatchBlockPrompt(latestFailedBlock);
              }}
              className={cn(
                RAIL_BTN_BASE,
                'h-6 min-h-[var(--control-h-xs)] bg-accent px-2 text-ui-xs text-accent-fg shadow-2xs hover:bg-accent-hover',
              )}
            >
              <Sparkles className="size-3 shrink-0" aria-hidden="true" />
              <span>{copy.diagnoseLatestButton}</span>
            </button>
          ) : null}

          {(!isControlled || onRefreshBlocks) ? (
            <button
              type="button"
              disabled={loading}
              aria-label={copy.refreshAria}
              title={copy.refreshAria}
              data-testid="terminal-blocks-refresh-btn"
              onClick={() => {
                void loadFromBridge();
              }}
              className={cn(
                RAIL_BTN_BASE,
                'size-6 border border-transparent text-fg-muted hover:border-border-subtle hover:bg-subtle hover:text-fg-primary',
              )}
            >
              <RefreshCw
                className={cn('size-3', loading && 'animate-spin motion-reduce:animate-none')}
                aria-hidden="true"
              />
            </button>
          ) : null}
        </div>
      </div>

      {/* ── Filter Bar + Sent Feedback ── */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-sidebar/60 px-3 py-1.5">
        <div
          role="group"
          aria-label={copy.filterGroupAria}
          className="inline-flex items-center gap-0.5 rounded-control border border-border-subtle bg-subtle p-0.5"
        >
          <button
            type="button"
            aria-pressed={filter === 'all'}
            data-testid="terminal-blocks-filter-all"
            onClick={() => {
              setFilter('all');
              setSelectedIndex(0);
            }}
            className={cn(
              RAIL_BTN_BASE,
              'h-6 min-h-[var(--control-h-xs)] px-2 text-ui-xs',
              filter === 'all'
                ? 'bg-elevated text-fg-primary shadow-2xs'
                : 'text-fg-muted hover:text-fg-primary',
            )}
          >
            <span>{copy.filterAll}</span>
          </button>
          <button
            type="button"
            aria-pressed={filter === 'failed'}
            data-testid="terminal-blocks-filter-failed"
            onClick={() => {
              setFilter('failed');
              setSelectedIndex(0);
            }}
            className={cn(
              RAIL_BTN_BASE,
              'h-6 min-h-[var(--control-h-xs)] px-2 text-ui-xs',
              filter === 'failed'
                ? 'bg-elevated text-danger shadow-2xs'
                : 'text-fg-muted hover:text-fg-primary',
            )}
          >
            <span>{copy.filterFailedOnly}</span>
            {failedCount > 0 ? (
              <span className="rounded-full bg-danger-soft px-1 py-0 font-mono text-ui-xs text-danger tabular-nums">
                {failedCount}
              </span>
            ) : null}
          </button>
        </div>

        {sentChip ? (
          <span
            role="status"
            aria-live="polite"
            data-testid="terminal-block-sent-feedback"
            className="inline-flex max-w-44 items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 font-mono text-ui-xs font-medium text-success"
            title={copy.sentFeedback(sentChip)}
          >
            <Check className="size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{copy.sentFeedback(sentChip)}</span>
          </span>
        ) : null}
      </div>

      {/* ── Timeline List ── */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {visibleBlocks.length === 0 ? (
          <div
            data-testid="terminal-blocks-empty-state"
            className="flex flex-col items-center justify-center rounded-card border border-dashed border-border-default bg-card/60 px-3 py-7 text-center"
          >
            <Terminal className="mb-1.5 size-4 text-fg-subtle" aria-hidden="true" />
            <p className="text-ui-xs font-medium text-fg-secondary">
              {filter === 'failed' ? copy.emptyFailedTitle : copy.emptyAllTitle}
            </p>
            <p className="mt-1 text-ui-xs text-fg-muted">
              {filter === 'failed' ? copy.emptyFailedHint : copy.emptyAllHint}
            </p>
          </div>
        ) : (
          <ol
            role="listbox"
            aria-label={copy.listboxAria}
            data-testid="terminal-blocks-listbox"
            className="relative space-y-2 border-l border-border-subtle pl-3"
          >
            {visibleBlocks.map((block, index) => {
              const sanitized = sanitizeBlockForDisplay(block);
              const isSelected = index === clampedIndex;
              const isExpanded = expandedBlockIds.has(block.id);
              const isFailed = block.status === 'failed';
              const isRunning = block.status === 'running';
              const durationText = isRunning
                ? copy.durationRunning
                : formatBlockDuration(block.durationMs, resolvedLocale);

              return (
                <li
                  key={block.id}
                  role="option"
                  aria-selected={isSelected}
                  data-testid={`terminal-block-item-${block.seq}`}
                  data-block-id={block.id}
                  data-block-status={block.status}
                  data-selected={String(isSelected)}
                  onMouseEnter={() => {
                    setSelectedIndex(index);
                  }}
                  className={cn(
                    'relative rounded-card border p-2 transition-[background-color,border-color,box-shadow] duration-fast ease-standard motion-reduce:transition-none',
                    isSelected
                      ? 'border-focus-ring/55 bg-card-selected shadow-xs'
                      : isFailed
                        ? 'border-danger/30 bg-card hover:border-danger/50 hover:bg-elevated'
                        : 'border-border-subtle bg-card hover:border-border-default hover:bg-elevated',
                  )}
                >
                  {/* Timeline rail node dot */}
                  <span
                    aria-hidden="true"
                    data-testid={`terminal-block-dot-${block.seq}`}
                    className={cn(
                      'absolute -left-[17px] top-3 size-2 rounded-full ring-2 ring-panel',
                      isRunning
                        ? 'bg-info animate-pulse motion-reduce:animate-none'
                        : isFailed
                          ? 'bg-danger'
                          : 'bg-success',
                    )}
                  />

                  {/* Top Row: Expand Toggle + Seq + Command */}
                  <div className="flex items-start gap-1.5">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      aria-label={
                        isExpanded
                          ? copy.collapsePreviewAria(block.seq)
                          : copy.expandPreviewAria(block.seq)
                      }
                      data-testid={`terminal-block-toggle-${block.seq}`}
                      onClick={() => {
                        setSelectedIndex(index);
                        toggleExpand(block.id);
                        onSelectBlock?.(block);
                      }}
                      className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-fg-muted transition-colors duration-fast ease-standard motion-reduce:transition-none hover:bg-subtle hover:text-fg-primary"
                    >
                      {isExpanded ? (
                        <ChevronDown className="size-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-baseline gap-1.5">
                        <span
                          data-testid={`terminal-block-seq-${block.seq}`}
                          className="shrink-0 font-mono text-ui-xs font-semibold text-fg-muted tabular-nums"
                        >
                          #{block.seq}
                        </span>
                        <code
                          data-testid={`terminal-block-cmd-${block.seq}`}
                          className="min-w-0 flex-1 truncate font-mono text-ui-xs font-medium text-fg-primary"
                          title={sanitized.command || copy.commandFallback}
                        >
                          {sanitized.command || copy.commandFallback}
                        </code>
                      </div>

                      {/* Metadata Pills: Exit Code + Duration + Redaction + Diagnose CTA */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1">
                          {/* Exit code pill: green 0 / red non-zero / info pulse running */}
                          {isRunning ? (
                            <Badge
                              tone="info"
                              size="sm"
                              data-testid={`terminal-block-exit-pill-${block.seq}`}
                              data-exit-state="running"
                            >
                              <span
                                aria-hidden="true"
                                className="size-1.5 rounded-full bg-info animate-pulse motion-reduce:animate-none"
                              />
                              <span>{copy.runningPill}</span>
                            </Badge>
                          ) : isFailed ? (
                            <Badge
                              tone="danger"
                              size="sm"
                              data-testid={`terminal-block-exit-pill-${block.seq}`}
                              data-exit-state="failed"
                            >
                              <XCircle className="size-3 shrink-0" aria-hidden="true" />
                              <span>{copy.failedExitPill(block.exitCode)}</span>
                            </Badge>
                          ) : (
                            <Badge
                              tone="success"
                              size="sm"
                              data-testid={`terminal-block-exit-pill-${block.seq}`}
                              data-exit-state="ok"
                            >
                              <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
                              <span>{copy.okExitPill(block.exitCode)}</span>
                            </Badge>
                          )}

                          {/* Duration badge */}
                          <span
                            data-testid={`terminal-block-duration-${block.seq}`}
                            className="inline-flex items-center gap-1 rounded-sm bg-subtle px-1.5 py-0.5 font-mono text-ui-xs text-fg-muted tabular-nums"
                          >
                            <Clock className="size-2.5 shrink-0 text-fg-subtle" aria-hidden="true" />
                            <span>{durationText}</span>
                          </span>

                          {/* Local redaction badge */}
                          {sanitized.redactionCount > 0 ? (
                            <Badge
                              tone="success"
                              size="sm"
                              data-testid={`terminal-block-redacted-${block.seq}`}
                            >
                              <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                              <span>{copy.redactedBadge(sanitized.redactionCount)}</span>
                            </Badge>
                          ) : null}
                        </div>

                        {/* 1-click Diagnose Failed Command (prominent on failed blocks) */}
                        {isFailed ? (
                          <button
                            type="button"
                            disabled={disabled}
                            title={copy.diagnoseFailedTitle}
                            aria-label={`${copy.diagnoseFailedButton} #${block.seq}`}
                            data-testid={`terminal-block-diagnose-btn-${block.seq}`}
                            onClick={() => {
                              dispatchBlockPrompt(block);
                            }}
                            className={cn(
                              RAIL_BTN_BASE,
                              'h-6 min-h-[var(--control-h-xs)] bg-danger-soft px-2 text-ui-xs text-danger hover:bg-danger hover:text-on-danger',
                            )}
                          >
                            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                            <span>{copy.diagnoseFailedButton}</span>
                          </button>
                        ) : isExpanded ? (
                          <button
                            type="button"
                            disabled={disabled}
                            title={copy.sendBlockTitle}
                            aria-label={`${copy.sendBlockButton} #${block.seq}`}
                            data-testid={`terminal-block-send-btn-${block.seq}`}
                            onClick={() => {
                              dispatchBlockPrompt(block);
                            }}
                            className={cn(
                              RAIL_BTN_BASE,
                              'h-6 min-h-[var(--control-h-xs)] border border-border-default bg-elevated px-2 text-ui-xs text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                            )}
                          >
                            <Sparkles className="size-3 shrink-0" aria-hidden="true" />
                            <span>{copy.sendBlockButton}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* Collapsible Locally Redacted Output Preview */}
                  {isExpanded ? (
                    <div
                      data-testid={`terminal-block-preview-${block.seq}`}
                      className="mt-2 space-y-1 border-t border-border-subtle pt-2 acf-fade-up"
                    >
                      {sanitized.outputPreview ? (
                        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-code border border-border-subtle bg-subtle/80 p-2 font-mono text-ui-xs leading-relaxed text-fg-primary">
                          {sanitized.outputPreview}
                        </pre>
                      ) : (
                        <p className="rounded-code border border-dashed border-border-subtle bg-subtle/40 px-2.5 py-2 text-ui-xs text-fg-muted">
                          {copy.previewEmptyHint}
                        </p>
                      )}
                      {sanitized.outputTruncated ? (
                        <p
                          data-testid={`terminal-block-truncated-${block.seq}`}
                          className="text-ui-xs text-fg-subtle"
                        >
                          {copy.previewTruncatedHint}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {/* ── Footer Keyboard Hint ── */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-sidebar/60 px-3 py-1.5 text-ui-xs text-fg-muted">
        <span data-testid="terminal-blocks-keyboard-hint">{copy.keyboardHint}</span>
      </div>
    </aside>
  );
}

export default TerminalBlockTimelineRail;
