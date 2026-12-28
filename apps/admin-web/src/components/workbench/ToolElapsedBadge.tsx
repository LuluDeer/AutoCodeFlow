import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import type { WorkbenchToolCall } from '../../pages/workbench/types-public';

export const ACTIVE_TOOL_STATUSES = new Set(['running', 'queued']);
const FAILED_TOOL_STATUSES = new Set(['failed', 'error', 'timeout', 'denied', 'circuit_open']);
const SUCCESS_TOOL_STATUSES = new Set(['ok', 'succeeded', 'completed']);

const LIVE_TICK_MS = 100;
const REDUCED_TICK_MS = 1000;
export const TOOL_TERMINAL_FLASH_MS = 450;

export type ToolFlashTone = 'success' | 'error' | 'default';

function parseEpochMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** 实时跳表格式化：<60s 展示 1.2s（一位小数），≥60s 展示分秒。 */
export function formatLiveToolElapsed(ms: number): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  if (safe < 60_000) return `${(safe / 1000).toFixed(1)}s`;
  const totalSeconds = Math.floor(safe / 1000);
  if (totalSeconds < 3600) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

function formatStaticToolDuration(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/**
 * 监听工具状态从 running / queued 转入终态，触发一次 450ms 的语义边框轻高亮。
 * 初始即处于终态的历史调用不触发，避免列表回放时整屏闪烁。
 */
export function useToolTerminalFlash(status: string): ToolFlashTone | null {
  const prevStatusRef = useRef(status);
  const [flashTone, setFlashTone] = useState<ToolFlashTone | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (!ACTIVE_TOOL_STATUSES.has(prev) || ACTIVE_TOOL_STATUSES.has(status)) {
      return undefined;
    }
    const tone: ToolFlashTone = FAILED_TOOL_STATUSES.has(status)
      ? 'error'
      : SUCCESS_TOOL_STATUSES.has(status)
        ? 'success'
        : 'default';
    setFlashTone(tone);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setFlashTone(null);
      timerRef.current = null;
    }, TOOL_TERMINAL_FLASH_MS);
    return undefined;
  }, [status]);

  useEffect(() => () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  return flashTone;
}

export interface ToolElapsedBadgeProps {
  call: WorkbenchToolCall;
}

export default function ToolElapsedBadge({ call }: ToolElapsedBadgeProps) {
  const { t } = useTranslation();
  const isActive = ACTIVE_TOOL_STATUSES.has(call.status);
  const startMs = parseEpochMs(call.createdAt);
  const endMs = parseEpochMs(call.stateChangedAt);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isActive || startMs === null) return undefined;
    setNowMs(Date.now());
    const tickMs = prefersReducedMotion() ? REDUCED_TICK_MS : LIVE_TICK_MS;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, tickMs);
    return () => window.clearInterval(timer);
  }, [isActive, startMs]);

  if (isActive) {
    if (startMs === null) return null;
    const label = formatLiveToolElapsed(Math.max(0, nowMs - startMs));
    return (
      <time
        className="cxwb-msg-time wb-ux-tool-elapsed wb-ux-tool-elapsed--live"
        data-testid="workbench-tool-elapsed"
        data-live="true"
        aria-label={t('workbench.tool.elapsedAria', { duration: label })}
        aria-live="off"
      >
        {label}
      </time>
    );
  }

  if (startMs === null || endMs === null || endMs < startMs) return null;
  const label = formatStaticToolDuration(endMs - startMs);
  return (
    <time
      className="cxwb-msg-time wb-ux-tool-elapsed"
      data-testid="workbench-tool-elapsed"
      data-live="false"
      aria-label={t('workbench.tool.durationAria', { duration: label })}
    >
      {label}
    </time>
  );
}
