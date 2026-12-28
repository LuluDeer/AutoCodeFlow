import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { Button, Tooltip, theme } from 'antd';
import type { ButtonProps, TooltipProps } from 'antd';
import { CheckOutlined, CloseOutlined, CopyOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import { useReducedMotion } from '../feedback/useReducedMotion';

export type TactileCopyState = 'idle' | 'copied' | 'failed';

export interface TactileCopyButtonProps {
  /** 待复制的文本，支持静态字符串或点击时惰性求值的函数。 */
  text: string | (() => string);
  /** 按钮尺寸，默认 `'small'`。 */
  size?: 'small' | 'middle';
  /** 可选按钮可见文案；不传时渲染紧凑图标按钮，传入后渲染图标+文案变体。 */
  label?: ReactNode;
  /** 复制成功后的按钮文案（仅传入 `label` 时生效，默认按当前语言展示「已复制 / Copied」）。 */
  copiedLabel?: ReactNode;
  /** 默认态 Tooltip 文案（默认「复制 / Copy」）。 */
  tooltip?: ReactNode;
  /** 复制成功态 Tooltip 文案（默认「已复制 / Copied」）。 */
  copiedTooltip?: ReactNode;
  /** 复制失败态 Tooltip 文案（默认「复制失败 / Copy failed」）。 */
  failedTooltip?: ReactNode;
  /** Tooltip 弹出方向，默认 `'top'`。 */
  tooltipPlacement?: TooltipProps['placement'];
  /** 是否关闭 Tooltip，默认 `false`。 */
  disableTooltip?: boolean;
  /** 复制成功/失败态自动恢复延时（ms），默认 `1800`。 */
  resetDelayMs?: number;
  /** 按钮样式变体；未传时无 `label` 默认 `'text'`，有 `label` 默认 `'default'`。 */
  type?: ButtonProps['type'];
  /** 禁用态。 */
  disabled?: boolean;
  /** 点击时阻止事件冒泡（适合置于可点击卡片或表格行内），默认 `false`。 */
  stopPropagation?: boolean;
  /** 复制成功回调。 */
  onCopied?: (copiedValue: string) => void;
  /** 复制失败回调。 */
  onCopyFailed?: () => void;
  /** 自定义无障碍名称。 */
  ariaLabel?: string;
  className?: string;
  style?: CSSProperties;
  /** 按钮 `data-testid`，默认 `'tactile-copy-button'`。 */
  testId?: string;
}

interface CopyTexts {
  copy: string;
  copied: string;
  failed: string;
}

const ZH_TEXTS: CopyTexts = {
  copy: '复制',
  copied: '已复制',
  failed: '复制失败',
};

const EN_TEXTS: CopyTexts = {
  copy: 'Copy',
  copied: 'Copied',
  failed: 'Copy failed',
};

const DEFAULT_RESET_DELAY_MS = 1800;
const STYLE_TAG_ID = 'acf-ux-tactile-copy-style';

function useTactileCopyStyle(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_TAG_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_TAG_ID;
    style.textContent = `
      @keyframes acfUxCopyCheckPop {
        0% {
          opacity: 0.25;
          transform: scale(0.68);
        }
        62% {
          opacity: 1;
          transform: scale(1.16);
        }
        100% {
          opacity: 1;
          transform: scale(1);
        }
      }
      @keyframes acfUxCopyIconRestore {
        0% {
          opacity: 0.45;
          transform: scale(0.86);
        }
        100% {
          opacity: 1;
          transform: scale(1);
        }
      }
      .acf-ux-copy-btn {
        transition-property: background-color, border-color, color, transform, opacity;
        transition-duration: 180ms;
        transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1);
      }
      .acf-ux-copy-btn:not(:disabled):active {
        transform: scale(0.96);
      }
      .acf-ux-copy-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition-property: color, transform, opacity;
        transition-duration: 180ms;
        transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1);
      }
      .acf-ux-copy-icon--pop {
        animation: acfUxCopyCheckPop 220ms cubic-bezier(0.22, 1, 0.36, 1) both;
      }
      .acf-ux-copy-icon--restore {
        animation: acfUxCopyIconRestore 180ms cubic-bezier(0.22, 1, 0.36, 1) both;
      }
      .acf-ux-copy-btn[data-reduced-motion='true'],
      .acf-ux-copy-btn[data-reduced-motion='true'] .acf-ux-copy-icon {
        transition-duration: 0.01ms;
      }
      .acf-ux-copy-btn[data-reduced-motion='true']:not(:disabled):active {
        transform: none;
      }
      .acf-ux-copy-btn[data-reduced-motion='true'] .acf-ux-copy-icon--pop,
      .acf-ux-copy-btn[data-reduced-motion='true'] .acf-ux-copy-icon--restore {
        animation: none;
      }
      @media (prefers-reduced-motion: reduce) {
        .acf-ux-copy-btn,
        .acf-ux-copy-icon {
          transition-duration: 0.01ms !important;
        }
        .acf-ux-copy-btn:not(:disabled):active {
          transform: none !important;
        }
        .acf-ux-copy-icon--pop,
        .acf-ux-copy-icon--restore {
          animation: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }, []);
}

/**
 * 触感复制微交互按钮。
 *
 * - 复用 `utils/clipboard.ts` 的 `copyText`（异步剪贴板 + `execCommand` 降级）；
 * - 点击成功后图标平滑切换为绿色 `CheckOutlined` 并附微缩放反馈，1.8s 后优雅恢复；
 * - 内置中英双语默认文案（「复制 / Copy」→「已复制 / Copied」），支持 `small` / `middle` 与 `label` 变体；
 * - 严格使用 AntD 6 `theme.useToken()` 令牌，显式 `transition-property`（零 `transition: all`）并遵守 `prefers-reduced-motion`。
 */
export function TactileCopyButton({
  text,
  size = 'small',
  label,
  copiedLabel,
  tooltip,
  copiedTooltip,
  failedTooltip,
  tooltipPlacement = 'top',
  disableTooltip = false,
  resetDelayMs = DEFAULT_RESET_DELAY_MS,
  type,
  disabled = false,
  stopPropagation = false,
  onCopied,
  onCopyFailed,
  ariaLabel,
  className,
  style,
  testId = 'tactile-copy-button',
}: TactileCopyButtonProps) {
  useTactileCopyStyle();
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const reducedMotion = useReducedMotion();

  const [copyState, setCopyState] = useState<TactileCopyState>('idle');
  const [hasInteracted, setHasInteracted] = useState(false);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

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

  const lang = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase();
  const texts = lang.startsWith('zh') ? ZH_TEXTS : EN_TEXTS;

  const hasLabel = label != null;
  const resolvedType: ButtonProps['type'] = type ?? (hasLabel ? 'default' : 'text');

  const resolvedTooltip: ReactNode =
    copyState === 'copied'
      ? (copiedTooltip ?? texts.copied)
      : copyState === 'failed'
        ? (failedTooltip ?? texts.failed)
        : (tooltip ?? texts.copy);

  const resolvedAriaLabel =
    ariaLabel ??
    (!hasLabel
      ? typeof resolvedTooltip === 'string'
        ? resolvedTooltip
        : copyState === 'copied'
          ? texts.copied
          : copyState === 'failed'
            ? texts.failed
            : texts.copy
      : undefined);

  const handleClick = useCallback(
    async (event: MouseEvent<HTMLElement>) => {
      if (stopPropagation) {
        event.stopPropagation();
      }
      if (disabled) return;

      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      const targetText = typeof text === 'function' ? text() : text;
      const ok = await copyText(targetText);
      if (!mountedRef.current) return;

      setHasInteracted(true);
      if (ok) {
        setCopyState('copied');
        onCopied?.(targetText);
      } else {
        setCopyState('failed');
        onCopyFailed?.();
      }

      const delay = Math.max(0, resetDelayMs);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current) {
          setCopyState('idle');
        }
      }, delay);
    },
    [disabled, onCopied, onCopyFailed, resetDelayMs, stopPropagation, text],
  );

  const iconClassName =
    copyState === 'copied'
      ? 'acf-ux-copy-icon acf-ux-copy-icon--pop'
      : copyState === 'idle' && hasInteracted
        ? 'acf-ux-copy-icon acf-ux-copy-icon--restore'
        : 'acf-ux-copy-icon';

  const iconNode =
    copyState === 'copied' ? (
      <span className={iconClassName} style={{ color: token.colorSuccess }}>
        <CheckOutlined />
      </span>
    ) : copyState === 'failed' ? (
      <span className={iconClassName} style={{ color: token.colorError }}>
        <CloseOutlined />
      </span>
    ) : (
      <span className={iconClassName}>
        <CopyOutlined />
      </span>
    );

  const stateStyle: CSSProperties =
    copyState === 'copied'
      ? {
          color: token.colorSuccess,
          backgroundColor: token.colorSuccessBg,
          ...(resolvedType !== 'text' && resolvedType !== 'link'
            ? { borderColor: token.colorSuccessBorder }
            : {}),
        }
      : copyState === 'failed'
        ? {
            color: token.colorError,
            backgroundColor: token.colorErrorBg,
            ...(resolvedType !== 'text' && resolvedType !== 'link'
              ? { borderColor: token.colorErrorBorder }
              : {}),
          }
        : {};

  const mergedClassName = ['acf-ux-copy-btn', className].filter(Boolean).join(' ');

  const visibleLabel =
    hasLabel ? (copyState === 'copied' ? (copiedLabel ?? texts.copied) : label) : null;

  const buttonNode = (
    <Button
      type={resolvedType}
      size={size}
      disabled={disabled}
      icon={iconNode}
      onClick={handleClick}
      aria-label={resolvedAriaLabel}
      data-testid={testId}
      data-copy-state={copyState}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      className={mergedClassName}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...stateStyle,
        ...style,
      }}
    >
      {visibleLabel}
    </Button>
  );

  if (disableTooltip) {
    return buttonNode;
  }

  return (
    <Tooltip title={resolvedTooltip} placement={tooltipPlacement}>
      {buttonNode}
    </Tooltip>
  );
}

export default TactileCopyButton;
