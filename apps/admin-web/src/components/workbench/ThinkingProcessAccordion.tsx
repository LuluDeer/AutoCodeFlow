/**
 * 工作台微交互组件：推理/思考过程手风琴（ThinkingProcessAccordion）。
 *
 * - 流式推理态：顶部展示克制动态脉冲指示器 + 「正在思考 · 3.2s」实时跳表；
 * - 完成态：自动收拢为一行柔和摘要（「已思考 4.8s · 展开推理过程」）；
 * - 展开/收起通过 CSS `grid-template-rows`（显式过渡 `grid-template-rows` + `opacity`，
 *   禁止 `transition: all`）丝滑驱动，完美适配亮/暗双主题与 `prefers-reduced-motion`。
 */
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { BulbOutlined, RightOutlined } from '@ant-design/icons';
import { theme } from 'antd';
import { useTranslation } from 'react-i18next';
import { useReducedMotion } from '../feedback/useReducedMotion';
import LiveElapsedTimer from './LiveElapsedTimer';

export interface ThinkingProcessAccordionProps {
  /** Agent 推理/思考过程正文。 */
  content: string;
  /** 是否处于流式推理中；从 `true` 切至 `false` 时自动收拢。 */
  streaming?: boolean;
  /** 已知推理耗时（毫秒）；流式态下省略时自动从进入流式起实时计时。 */
  durationMs?: number;
  /** 初始是否展开；省略时流式态默认展开、非流式态默认收起。 */
  defaultExpanded?: boolean;
  /** 可选推理开始时间戳，用于和外部计时源对齐。 */
  startedAt?: string | number | Date;
  className?: string;
  style?: CSSProperties;
  /** 测试锚点，默认 `thinking-process-accordion`。 */
  dataTestId?: string;
}

const STYLE_ID = 'acf-thinking-process-accordion-style';
const PANEL_TRANSITION = 'grid-template-rows 200ms cubic-bezier(0.16, 1, 0.3, 1), opacity 180ms ease';
const CHEVRON_TRANSITION = 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)';

interface ThinkingCopy {
  thinkingPrefix: string;
  thoughtPrefix: string;
  thoughtNoDuration: string;
  expandAction: string;
  collapseAction: string;
  streamingPlaceholder: string;
  regionLabel: string;
}

const COPY: Record<'zh' | 'en', ThinkingCopy> = {
  zh: {
    thinkingPrefix: '正在思考',
    thoughtPrefix: '已思考',
    thoughtNoDuration: '已思考',
    expandAction: '展开推理过程',
    collapseAction: '收起推理过程',
    streamingPlaceholder: '正在组织推理步骤…',
    regionLabel: '推理过程',
  },
  en: {
    thinkingPrefix: 'Thinking',
    thoughtPrefix: 'Thought for',
    thoughtNoDuration: 'Thought',
    expandAction: 'Show reasoning',
    collapseAction: 'Hide reasoning',
    streamingPlaceholder: 'Organizing reasoning steps…',
    regionLabel: 'Reasoning process',
  },
};

function toEpochMs(value: string | number | Date | undefined): number | null {
  if (value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function useThinkingAccordionStyle(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    const styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = `
      @keyframes acfThinkingPulseRing {
        0% {
          transform: scale(0.85);
          opacity: 0.65;
        }
        70% {
          transform: scale(2.15);
          opacity: 0;
        }
        100% {
          transform: scale(2.15);
          opacity: 0;
        }
      }
      @keyframes acfThinkingPulseCore {
        0%, 100% {
          opacity: 1;
        }
        50% {
          opacity: 0.6;
        }
      }
      .acf-thinking-accordion {
        border-radius: var(--cx-radius-sm, 8px);
        transition: border-color 180ms ease, background-color 180ms ease;
      }
      .acf-thinking-trigger {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        padding: 7px 11px;
        border: 0;
        border-radius: inherit;
        background: transparent;
        text-align: left;
        cursor: pointer;
        font: inherit;
        transition: background-color 150ms ease, color 150ms ease;
      }
      .acf-thinking-trigger:hover {
        background: var(--cx-surface-3, rgba(148, 163, 184, 0.12));
      }
      .acf-thinking-trigger:focus-visible {
        outline: 2px solid var(--acf-color-focus-ring, var(--cx-accent, currentColor));
        outline-offset: -2px;
      }
      .acf-thinking-pulse-ring {
        animation: acfThinkingPulseRing 1.9s cubic-bezier(0.16, 1, 0.3, 1) infinite;
      }
      .acf-thinking-pulse-core {
        animation: acfThinkingPulseCore 1.9s ease-in-out infinite;
      }
      .acf-thinking-panel {
        display: grid;
        grid-template-rows: 0fr;
        opacity: 0;
        transition: ${PANEL_TRANSITION};
      }
      .acf-thinking-panel[data-expanded="true"] {
        grid-template-rows: 1fr;
        opacity: 1;
      }
      .acf-thinking-panel-inner {
        overflow: hidden;
        min-height: 0;
      }
      .acf-thinking-chevron {
        transition: ${CHEVRON_TRANSITION};
      }
      @media (prefers-reduced-motion: reduce) {
        .acf-thinking-pulse-ring,
        .acf-thinking-pulse-core {
          animation: none !important;
        }
        .acf-thinking-accordion,
        .acf-thinking-trigger,
        .acf-thinking-chevron,
        .acf-thinking-panel {
          transition-duration: 0.01ms !important;
          transition-delay: 0s !important;
        }
      }
    `;
    document.head.appendChild(styleEl);
  }, []);
}

export function ThinkingProcessAccordion({
  content,
  streaming = false,
  durationMs,
  defaultExpanded,
  startedAt,
  className,
  style,
  dataTestId = 'thinking-process-accordion',
}: ThinkingProcessAccordionProps) {
  useThinkingAccordionStyle();

  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const reducedMotion = useReducedMotion();
  const panelId = useId();

  const lang: 'zh' | 'en' = (i18n.resolvedLanguage || i18n.language || 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[lang];

  const startedAtMs = toEpochMs(startedAt);
  const validDurationMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? durationMs
      : null;

  const [expanded, setExpanded] = useState<boolean>(() =>
    defaultExpanded !== undefined ? defaultExpanded : streaming,
  );

  const [streamWindow, setStreamWindow] = useState<{
    startedAt: number | null;
    finishedAt: number | null;
  }>(() => ({
    startedAt: streaming ? (startedAtMs ?? Date.now() - (validDurationMs ?? 0)) : null,
    finishedAt: null,
  }));

  const prevStreamingRef = useRef<boolean>(streaming);

  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = streaming;

    if (wasStreaming && !streaming) {
      setExpanded(false);
      setStreamWindow((prev) => ({
        startedAt: prev.startedAt ?? startedAtMs,
        finishedAt: Date.now(),
      }));
    } else if (!wasStreaming && streaming) {
      setStreamWindow({
        startedAt: startedAtMs ?? Date.now() - (validDurationMs ?? 0),
        finishedAt: null,
      });
      setExpanded(true);
    }
  }, [streaming, startedAtMs, validDurationMs]);

  const trimmedContent = content.trim();
  if (!streaming && !trimmedContent) {
    return null;
  }

  const liveStartMs = startedAtMs ?? streamWindow.startedAt ?? Date.now();
  const completedDurationMs =
    validDurationMs !== null
      ? validDurationMs
      : streamWindow.startedAt !== null && streamWindow.finishedAt !== null
        ? Math.max(0, streamWindow.finishedAt - streamWindow.startedAt)
        : null;

  const actionLabel = expanded ? copy.collapseAction : copy.expandAction;
  const accentColor = `var(--cx-info, ${token.colorPrimary})`;
  const borderColor = streaming
    ? `var(--cx-info-line, ${token.colorInfoBorder})`
    : `var(--cx-border, ${token.colorBorderSecondary})`;
  const surfaceBg = streaming
    ? `color-mix(in srgb, var(--cx-info-soft, ${token.colorInfoBg}) 45%, var(--cx-surface-2, ${token.colorFillQuaternary}))`
    : `var(--cx-surface-2, ${token.colorFillQuaternary})`;

  return (
    <div
      data-testid={dataTestId}
      data-streaming={streaming ? 'true' : 'false'}
      data-expanded={expanded ? 'true' : 'false'}
      className={['acf-thinking-accordion', className].filter(Boolean).join(' ')}
      style={{
        border: `1px solid ${borderColor}`,
        background: surfaceBg,
        color: `var(--cx-ink-2, ${token.colorTextSecondary})`,
        marginBlock: 4,
        transition: reducedMotion ? 'none' : 'border-color 180ms ease, background-color 180ms ease',
        ...style,
      }}
    >
      <button
        type="button"
        className="acf-thinking-trigger"
        data-testid={`${dataTestId}-trigger`}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((prev) => !prev)}
        style={{
          color: streaming
            ? `var(--cx-ink, ${token.colorText})`
            : `var(--cx-ink-2, ${token.colorTextSecondary})`,
          transition: reducedMotion ? 'none' : 'background-color 150ms ease, color 150ms ease',
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            minWidth: 0,
            fontSize: 12.5,
            lineHeight: 1.45,
          }}
        >
          {streaming ? (
            <span
              aria-hidden="true"
              data-testid={`${dataTestId}-pulse`}
              style={{
                position: 'relative',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 14,
                height: 14,
                flex: '0 0 auto',
              }}
            >
              <span
                className={reducedMotion ? undefined : 'acf-thinking-pulse-ring'}
                style={{
                  position: 'absolute',
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: accentColor,
                  opacity: reducedMotion ? 0 : 0.45,
                }}
              />
              <span
                className={reducedMotion ? undefined : 'acf-thinking-pulse-core'}
                style={{
                  position: 'relative',
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: accentColor,
                }}
              />
            </span>
          ) : (
            <BulbOutlined
              aria-hidden="true"
              style={{
                fontSize: 13,
                color: `var(--cx-ink-3, ${token.colorTextTertiary})`,
                flex: '0 0 auto',
              }}
            />
          )}

          <span
            data-testid={`${dataTestId}-summary`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              minWidth: 0,
            }}
          >
            {streaming ? (
              <>
                <span style={{ fontWeight: 500 }}>{copy.thinkingPrefix}</span>
                <span
                  aria-hidden="true"
                  style={{
                    color: `var(--cx-ink-3, ${token.colorTextTertiary})`,
                    whiteSpace: 'pre',
                  }}
                >
                  {' · '}
                </span>
                <LiveElapsedTimer
                  startedAt={liveStartMs}
                  running
                  dataTestId={`${dataTestId}-timer`}
                  style={{
                    fontFamily: 'var(--font-mono, monospace)',
                    fontSize: 12,
                    color: `var(--cx-ink-2, ${token.colorTextSecondary})`,
                  }}
                />
              </>
            ) : completedDurationMs !== null ? (
              <>
                <span style={{ fontWeight: 500, whiteSpace: 'pre' }}>{`${copy.thoughtPrefix} `}</span>
                <LiveElapsedTimer
                  startedAt={0}
                  finishedAt={completedDurationMs}
                  running={false}
                  dataTestId={`${dataTestId}-timer`}
                  style={{
                    fontFamily: 'var(--font-mono, monospace)',
                    fontSize: 12,
                    color: `var(--cx-ink-2, ${token.colorTextSecondary})`,
                  }}
                />
                <span
                  aria-hidden="true"
                  style={{
                    color: `var(--cx-ink-3, ${token.colorTextTertiary})`,
                    whiteSpace: 'pre',
                  }}
                >
                  {' · '}
                </span>
                <span style={{ color: `var(--cx-ink-3, ${token.colorTextTertiary})` }}>
                  {actionLabel}
                </span>
              </>
            ) : (
              <>
                <span style={{ fontWeight: 500 }}>{copy.thoughtNoDuration}</span>
                <span
                  aria-hidden="true"
                  style={{
                    color: `var(--cx-ink-3, ${token.colorTextTertiary})`,
                    whiteSpace: 'pre',
                  }}
                >
                  {' · '}
                </span>
                <span style={{ color: `var(--cx-ink-3, ${token.colorTextTertiary})` }}>
                  {actionLabel}
                </span>
              </>
            )}
          </span>
        </span>

        <RightOutlined
          aria-hidden="true"
          className="acf-thinking-chevron"
          style={{
            fontSize: 10,
            color: `var(--cx-ink-3, ${token.colorTextTertiary})`,
            flex: '0 0 auto',
            transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)',
            transition: reducedMotion ? 'none' : CHEVRON_TRANSITION,
          }}
        />
      </button>

      <div
        id={panelId}
        role="region"
        aria-label={copy.regionLabel}
        aria-hidden={!expanded}
        data-testid={`${dataTestId}-panel`}
        data-expanded={expanded ? 'true' : 'false'}
        className="acf-thinking-panel"
        style={{
          display: 'grid',
          gridTemplateRows: expanded ? '1fr' : '0fr',
          opacity: expanded ? 1 : 0,
          transition: reducedMotion ? 'none' : PANEL_TRANSITION,
          pointerEvents: expanded ? 'auto' : 'none',
        }}
      >
        <div className="acf-thinking-panel-inner">
          <div
            data-testid={`${dataTestId}-content`}
            style={{
              padding: '2px 12px 10px 14px',
              marginLeft: 17,
              marginBottom: 4,
              borderLeft: `2px solid var(--cx-border-strong, ${token.colorBorder})`,
              color: `var(--cx-ink-2, ${token.colorTextSecondary})`,
              fontSize: 12.5,
              lineHeight: 1.65,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 320,
              overflowY: 'auto',
            }}
          >
            {trimmedContent ? content : (
              <span style={{ color: `var(--cx-ink-3, ${token.colorTextTertiary})` }}>
                {copy.streamingPlaceholder}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default ThinkingProcessAccordion;
