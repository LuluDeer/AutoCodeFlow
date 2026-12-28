/**
 * 工作台微交互组件：悬浮回到底部胶囊按钮（ScrollToBottomPill）。
 *
 * - 当用户向上翻阅长对话离开底部时，以 `transform` + `opacity` 显式过渡平滑上浮淡入；
 * - 若有新消息到达，展示醒目未读数字徽标（如「3 条新动态 · 回到底部」）；
 * - 到达底部时优雅淡出，同时施加 `pointer-events: none` 与 `tabIndex={-1}`，零点击/焦点遮挡；
 * - 严禁 `transition: all`，全面适配亮/暗双主题与 `prefers-reduced-motion`。
 */
import { useEffect, type CSSProperties } from 'react';
import { ArrowDownOutlined } from '@ant-design/icons';
import { theme } from 'antd';
import { useTranslation } from 'react-i18next';
import { useReducedMotion } from '../feedback/useReducedMotion';

export interface ScrollToBottomPillProps {
  /** 是否可见（离开底部时为 `true`，贴底时为 `false`）。 */
  visible: boolean;
  /** 离开底部期间新到达的动态/消息数量。 */
  unreadCount?: number;
  /** 当前会话是否仍在流式输出。 */
  streaming?: boolean;
  /** 点击回到最新底部回调。 */
  onClick: () => void;
  className?: string;
  style?: CSSProperties;
  /** 测试锚点，默认 `scroll-to-bottom-pill`。 */
  dataTestId?: string;
}

const STYLE_ID = 'acf-scroll-to-bottom-pill-style';
const WRAP_TRANSITION = 'transform 220ms cubic-bezier(0.16, 1, 0.3, 1), opacity 180ms ease';
const BUTTON_TRANSITION =
  'background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease';

interface PillCopy {
  backToBottom: string;
  streamingBackToBottom: string;
  unreadBackToBottom: (badgeText: string, count: number) => string;
}

const COPY: Record<'zh' | 'en', PillCopy> = {
  zh: {
    backToBottom: '回到底部',
    streamingBackToBottom: '正在回复 · 回到底部',
    unreadBackToBottom: (badgeText) => `${badgeText} 条新动态 · 回到底部`,
  },
  en: {
    backToBottom: 'Scroll to bottom',
    streamingBackToBottom: 'Streaming · Scroll to bottom',
    unreadBackToBottom: (badgeText, count) =>
      count === 1
        ? '1 new update · Scroll to bottom'
        : `${badgeText} new updates · Scroll to bottom`,
  },
};

function useScrollToBottomPillStyle(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    const styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = `
      @keyframes acfScrollPillPulse {
        0%, 100% {
          transform: scale(1);
          opacity: 1;
        }
        50% {
          transform: scale(1.28);
          opacity: 0.55;
        }
      }
      .acf-scroll-pill-wrap {
        transition: ${WRAP_TRANSITION};
      }
      .acf-scroll-pill-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        height: 32px;
        padding: 0 13px;
        border-radius: 999px;
        font-size: 12.5px;
        font-weight: 500;
        line-height: 1;
        white-space: nowrap;
        cursor: pointer;
        user-select: none;
        transition: ${BUTTON_TRANSITION};
      }
      .acf-scroll-pill-btn:hover {
        transform: translateY(-1px);
      }
      .acf-scroll-pill-btn:active {
        transform: translateY(0);
      }
      .acf-scroll-pill-btn:focus-visible {
        outline: 2px solid var(--acf-color-focus-ring, var(--cx-accent, currentColor));
        outline-offset: 2px;
      }
      .acf-scroll-pill-live-dot {
        animation: acfScrollPillPulse 1.6s ease-in-out infinite;
      }
      @media (prefers-reduced-motion: reduce) {
        .acf-scroll-pill-live-dot {
          animation: none !important;
        }
        .acf-scroll-pill-wrap,
        .acf-scroll-pill-btn {
          transition-duration: 0.01ms !important;
          transition-delay: 0s !important;
        }
        .acf-scroll-pill-btn:hover,
        .acf-scroll-pill-btn:active {
          transform: none !important;
        }
      }
    `;
    document.head.appendChild(styleEl);
  }, []);
}

export function ScrollToBottomPill({
  visible,
  unreadCount = 0,
  streaming = false,
  onClick,
  className,
  style,
  dataTestId = 'scroll-to-bottom-pill',
}: ScrollToBottomPillProps) {
  useScrollToBottomPillStyle();

  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const reducedMotion = useReducedMotion();

  const lang: 'zh' | 'en' = (i18n.resolvedLanguage || i18n.language || 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[lang];

  const safeUnread =
    typeof unreadCount === 'number' && Number.isFinite(unreadCount) && unreadCount > 0
      ? Math.floor(unreadCount)
      : 0;
  const hasUnread = safeUnread > 0;
  const badgeText = safeUnread > 99 ? '99+' : String(safeUnread);

  const label = hasUnread
    ? copy.unreadBackToBottom(badgeText, safeUnread)
    : streaming
      ? copy.streamingBackToBottom
      : copy.backToBottom;

  const hiddenTransform = reducedMotion
    ? 'translateX(-50%) translateY(0) scale(1)'
    : 'translateX(-50%) translateY(10px) scale(0.96)';

  const handleClick = () => {
    if (!visible) return;
    onClick();
  };

  return (
    <div
      data-testid={`${dataTestId}-wrapper`}
      data-visible={visible ? 'true' : 'false'}
      aria-hidden={!visible}
      className={['acf-scroll-pill-wrap', className].filter(Boolean).join(' ')}
      style={{
        position: 'absolute',
        left: '50%',
        bottom: 12,
        zIndex: 10,
        opacity: visible ? 1 : 0,
        transform: visible ? 'translateX(-50%) translateY(0) scale(1)' : hiddenTransform,
        transition: reducedMotion ? 'none' : WRAP_TRANSITION,
        pointerEvents: visible ? 'auto' : 'none',
        ...style,
      }}
    >
      <button
        type="button"
        data-testid={dataTestId}
        data-visible={visible ? 'true' : 'false'}
        data-unread={String(safeUnread)}
        data-streaming={streaming ? 'true' : 'false'}
        tabIndex={visible ? 0 : -1}
        aria-hidden={!visible}
        aria-label={label}
        onClick={handleClick}
        className="acf-scroll-pill-btn"
        style={{
          background: `var(--cx-surface, ${token.colorBgElevated})`,
          color: `var(--cx-ink, ${token.colorText})`,
          border: `1px solid ${
            hasUnread
              ? `var(--cx-info-line, ${token.colorInfoBorder})`
              : `var(--cx-border-strong, ${token.colorBorder})`
          }`,
          boxShadow: `var(--cx-shadow-hover, ${token.boxShadowSecondary})`,
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
          pointerEvents: visible ? 'auto' : 'none',
          transition: reducedMotion ? 'none' : BUTTON_TRANSITION,
        }}
      >
        {hasUnread ? (
          <span
            aria-hidden="true"
            data-testid={`${dataTestId}-badge`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: 18,
              height: 18,
              paddingInline: 5,
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              lineHeight: 1,
              fontVariantNumeric: 'tabular-nums',
              fontFeatureSettings: '"tnum" 1',
              background: `var(--cx-accent, ${token.colorPrimary})`,
              color: `var(--acf-color-on-primary, ${token.colorTextLightSolid})`,
            }}
          >
            {badgeText}
          </span>
        ) : streaming ? (
          <span
            aria-hidden="true"
            data-testid={`${dataTestId}-live-dot`}
            className={reducedMotion ? undefined : 'acf-scroll-pill-live-dot'}
            style={{
              display: 'inline-block',
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: `var(--cx-info, ${token.colorPrimary})`,
              flex: '0 0 auto',
            }}
          />
        ) : null}

        <span data-testid={`${dataTestId}-label`}>{label}</span>

        <ArrowDownOutlined
          aria-hidden="true"
          style={{
            fontSize: 11,
            color: hasUnread
              ? `var(--cx-info, ${token.colorPrimary})`
              : `var(--cx-ink-2, ${token.colorTextSecondary})`,
          }}
        />
      </button>
    </div>
  );
}

export default ScrollToBottomPill;
