import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BulbOutlined, RightOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import MarkdownView from '../MarkdownView';
import { prefersReducedMotion } from '../../utils/scroll-reduced';

const DEFAULT_PREVIEW_MAX = 72;
const ACTIVE_TICK_MS = 100;
const REDUCED_TICK_MS = 1000;

export interface StreamingReasoningPanelProps {
  text: string;
  /** 是否处于流式生成期（非终态草稿为 true，持久化 reasoning step 为 false）。 */
  streaming: boolean;
  /** 正文是否已开始输出；进入正文流式输出且用户未手动展开时自动收敛折叠。 */
  hasContentOutput?: boolean;
  /** 可选创建时间（流式计时起点参考）。 */
  createdAt?: string | null;
  /** 可选已知耗时（毫秒）。 */
  durationMs?: number | null;
  /** 外部测试锚点，liveDraft.reasoning 传 workbench-live-draft-reasoning。 */
  testId?: string;
  className?: string;
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** 抽取推理文本中最后一条非空行并做轻度清洗与截断，供单行动态摘要头展示。 */
export function extractLatestReasoningLine(text: string, maxLen = DEFAULT_PREVIEW_MAX): string {
  if (!text) return '';
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const cleaned = lines[i]
      .trim()
      .replace(/^#+\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^>\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
  }
  return '';
}

export function formatReasoningElapsed(ms: number): string {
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

/** 正文流式输出末尾的柔和脉动光标（prefers-reduced-motion 下由 CSS 降级为静态竖线）。 */
export function StreamingCursor() {
  return (
    <span
      className="wb-ux-stream-cursor"
      data-testid="workbench-stream-cursor"
      aria-hidden="true"
    />
  );
}

export default function StreamingReasoningPanel({
  text,
  streaming,
  hasContentOutput = false,
  createdAt,
  durationMs = null,
  testId = 'workbench-reasoning-panel',
  className,
}: StreamingReasoningPanelProps) {
  const { t } = useTranslation();
  const bodyId = useId();
  const isThinkingActive = streaming && !hasContentOutput;

  const [userChoice, setUserChoice] = useState<'expanded' | 'collapsed' | null>(null);
  const [expanded, setExpanded] = useState<boolean>(isThinkingActive);
  const wasThinkingRef = useRef<boolean>(isThinkingActive);

  // 计时起点：仅在主动思考期才启用本地时钟，持久化 step 缺耗时不伪造 0.0s。
  const startMsRef = useRef<number | null>(
    isThinkingActive ? (parseTimestampMs(createdAt) ?? Date.now()) : null,
  );
  const [elapsedMs, setElapsedMs] = useState<number | null>(() => {
    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
      return durationMs;
    }
    if (isThinkingActive && startMsRef.current !== null) {
      return Math.max(0, Date.now() - startMsRef.current);
    }
    return null;
  });

  // 当正文开始流式输出或离开思考期且用户未手动展开时，自动收敛折叠。
  useEffect(() => {
    if (isThinkingActive) {
      if (startMsRef.current === null) {
        startMsRef.current = parseTimestampMs(createdAt) ?? Date.now();
      }
      if (userChoice === null) {
        setExpanded(true);
      }
      wasThinkingRef.current = true;
      return;
    }
    if (wasThinkingRef.current && startMsRef.current !== null && durationMs === null) {
      setElapsedMs(Math.max(0, Date.now() - startMsRef.current));
    }
    wasThinkingRef.current = false;
    if (userChoice !== 'expanded') {
      setExpanded(false);
    }
  }, [isThinkingActive, userChoice, createdAt, durationMs]);

  // 若外部显式提供了 durationMs，同步之。
  useEffect(() => {
    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
      setElapsedMs(durationMs);
    }
  }, [durationMs]);

  // 流式思考期实时跳表；reduced-motion 下降频至 1s，退出思考期立刻停表。
  useEffect(() => {
    if (!isThinkingActive || durationMs !== null) return undefined;
    if (startMsRef.current === null) {
      startMsRef.current = parseTimestampMs(createdAt) ?? Date.now();
    }
    const update = () => {
      if (startMsRef.current !== null) {
        setElapsedMs(Math.max(0, Date.now() - startMsRef.current));
      }
    };
    update();
    const tickMs = prefersReducedMotion() ? REDUCED_TICK_MS : ACTIVE_TICK_MS;
    const timer = window.setInterval(update, tickMs);
    return () => window.clearInterval(timer);
  }, [isThinkingActive, createdAt, durationMs]);

  const latestLine = useMemo(() => extractLatestReasoningLine(text), [text]);
  const statusLabel = isThinkingActive
    ? t('workbench.timeline.thinking')
    : t('workbench.timeline.thought');

  const handleToggle = () => {
    const next = !expanded;
    setExpanded(next);
    setUserChoice(next ? 'expanded' : 'collapsed');
  };

  const rootClass = [
    'wb-ux-reasoning',
    isThinkingActive ? 'wb-ux-reasoning--streaming' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={rootClass}
      data-testid={testId}
      data-streaming={isThinkingActive ? 'true' : 'false'}
      data-expanded={expanded ? 'true' : 'false'}
    >
      <button
        type="button"
        className="wb-ux-reasoning-head"
        aria-expanded={expanded}
        aria-controls={bodyId}
        aria-label={expanded ? t('workbench.timeline.reasoningCollapse') : t('workbench.timeline.reasoningExpand')}
        onClick={handleToggle}
      >
        <BulbOutlined className="wb-ux-reasoning-icon" aria-hidden="true" />
        <span className="wb-ux-reasoning-status">{statusLabel}</span>
        {elapsedMs !== null ? (
          <time
            className="wb-ux-reasoning-elapsed"
            data-testid="workbench-reasoning-elapsed"
          >
            {formatReasoningElapsed(elapsedMs)}
          </time>
        ) : null}
        {latestLine ? (
          <>
            <span className="wb-ux-reasoning-sep" aria-hidden="true">·</span>
            <span
              className="wb-ux-reasoning-preview"
              data-testid="workbench-reasoning-preview"
            >
              {latestLine}
            </span>
          </>
        ) : null}
        <RightOutlined
          className="wb-ux-reasoning-chevron"
          data-expanded={expanded ? 'true' : 'false'}
          aria-hidden="true"
        />
      </button>

      <div
        id={bodyId}
        className="wb-ux-reasoning-collapse"
        data-expanded={expanded ? 'true' : 'false'}
        aria-hidden={!expanded}
      >
        <div className="wb-ux-reasoning-collapse-inner">
          <div className="wb-ux-reasoning-body">
            <MarkdownView source={text} />
          </div>
        </div>
      </div>
    </div>
  );
}
