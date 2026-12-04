import { useEffect, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import './feedback.css';
import { StateBlock, type StateTone } from './StateBlock';

/**
 * `load-failed` = the data could not be read (transport/parse/permission
 * failure): retryable, announced as an alert.
 * `no-data` = the read succeeded and the result is genuinely zero: not a
 * failure, announced as a polite status. Use EmptyState for the generic
 * factually-empty case; this variant is for callers that already live in an
 * error flow but must not claim a failure.
 */
export type ErrorKind = 'load-failed' | 'no-data';

export interface ErrorStateProps {
  /** Override headline. Defaults to an English i18n-style key-free label. */
  title?: string;
  description?: ReactNode;
  icon?: ReactNode;
  /** Retry button text. Default: `Retry`. */
  retryLabel?: string;
  onRetry?: () => void;
  /** Disables the retry button and exposes `aria-busy`. Default: `false`. */
  retrying?: boolean;
  /** Distinguishes a failed read from a factual zero. Default: `load-failed`. */
  kind?: ErrorKind;
  /** Colour override. Defaults to danger for failures, neutral for zero. */
  tone?: StateTone;
  className?: string;
  extra?: ReactNode;
}

function WarningGlyph() {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" focusable="false">
      <path
        d="M12 3.6 2.8 19.4a1.5 1.5 0 0 0 1.3 2.25h15.8a1.5 1.5 0 0 0 1.3-2.25L12 3.6Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M12 9v5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="12" cy="17.4" r="1" fill="currentColor" />
    </svg>
  );
}

function ZeroGlyph() {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" focusable="false">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M7.5 12h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

/** ErrorState — actionable failure surface with an optional retry action. */
export function ErrorState({
  title,
  description,
  icon,
  retryLabel = 'Retry',
  onRetry,
  retrying = false,
  kind = 'load-failed',
  tone,
  className,
  extra,
}: ErrorStateProps) {
  const isFailure = kind === 'load-failed';
  const resolvedTone: StateTone = tone ?? (isFailure ? 'danger' : 'neutral');

  const actions = onRetry ? (
    <button
      type="button"
      className="acf-fb-btn acf-fb-btn--primary"
      onClick={onRetry}
      disabled={retrying}
      aria-busy={retrying ? 'true' : undefined}
    >
      {retrying && <span className="acf-fb-btn__spinner" aria-hidden="true" />}
      <span>{retryLabel}</span>
    </button>
  ) : undefined;

  return (
    <StateBlock
      className={className ? `acf-fb-error ${className}` : 'acf-fb-error'}
      tone={resolvedTone}
      role={isFailure ? 'alert' : 'status'}
      ariaLive={isFailure ? 'assertive' : 'polite'}
      dataKind={kind}
      icon={icon ?? (isFailure ? <WarningGlyph /> : <ZeroGlyph />)}
      title={title ?? (isFailure ? 'Something went wrong' : 'No data')}
      description={description}
      actions={actions}
      extra={extra}
    />
  );
}

// ────────────────────────────────────────────────────────────────────────────
// F3（web-perf 2026-12-01，P1）：整页状态面板 —— 用本地轻量 SVG 替代 antd
// `Result` 的三张 404/403/500 插画。
//
// 为什么必须换掉 `antd/es/result`：它在 `status="404|403|500"` 时映射到
// `antd/es/result/{noFound,unauthorized,serverError}.js` 三张内联 SVG 插画
// （实测 11,455 + 11,035 + 13,677 = 36,167 B raw / ≈10 KB gz），且三张图被
// `Result/index` 一并静态引用——只要首屏静态图里有一个 `Result`，三张图全下。
// 而 `Result` 的三个消费方（RouteErrorBoundary / ErrorFallback / RequireAdmin）
// 全部在首屏静态依赖链上（router.tsx / main.tsx 静态 import）。
//
// 判据：整页错误/门控面板是**错误链路上的最后一道 UI**，它不该依赖任何重量级
// 第三方渲染面（审计 F3「备选」原文：错误页不该依赖它正在报告的故障链路上的
// 任何资源）。因此这里用零 antd 依赖的本地 SVG + StateBlock 布局做同一个原语，
// 三个入口共用一份（不许各写一套，否则三处视觉必然漂移）。
//
// 三个入口的消费点：
//   - components/RouteErrorBoundary.tsx（react-router errorElement）
//   - components/ErrorFallback.tsx（react-dom 根 ErrorBoundary）
//   - components/RequireAdmin.tsx（403 门控页 / profile 拉取失败页）
// 首屏守卫见 __tests__/first-paint-no-unused-vendor.test.ts 的「F3」段。
// ────────────────────────────────────────────────────────────────────────────

/**
 * 整页状态面板的语义类别。`403/404/500` 与 antd `Result` 的 status 取值保持
 * 同名，便于调用点按路由状态码直接映射，不做二次翻译。
 */
export type ResultStatus = 'error' | 'warning' | 'info' | 'success' | '403' | '404' | '500';

const RESULT_TONE: Record<ResultStatus, StateTone> = {
  error: 'danger',
  '500': 'danger',
  '403': 'warning',
  '404': 'neutral',
  warning: 'warning',
  info: 'info',
  success: 'success',
};

/** 只有失败类状态才抢焦点/用 assertive；info/success 是有话好好说的。 */
const RESULT_IS_FAILURE: Record<ResultStatus, boolean> = {
  error: true,
  '500': true,
  '403': true,
  '404': false,
  warning: true,
  info: false,
  success: false,
};

/**
 * 本地插画外框：`1em` 见方，尺寸由外层 `font-size` 决定（与 ErrorState 的
 * glyph 同一套缩放约定）。内层柔和底圆用 currentColor + 低透明度，随 tone 变色，
 * 因此亮/暗主题与 danger/warning/neutral 语义自动跟随，不需要额外的主题分支。
 */
function IllustrationFrame({ children }: { children: ReactNode }) {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 64 64"
      fill="none"
      focusable="false"
      aria-hidden="true"
    >
      <circle cx="32" cy="32" r="27" fill="currentColor" opacity="0.09" />
      {children}
    </svg>
  );
}

/** 404：放大镜里的问号 —— 「找不到了」，不追求写实，只求一眼可读。 */
function NotFoundGlyph() {
  return (
    <IllustrationFrame>
      <circle cx="28" cy="28" r="11.5" stroke="currentColor" strokeWidth="2.6" />
      <path d="M36.4 36.4 46.5 46.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      <path
        d="M25.1 24.6a3.6 3.6 0 0 1 6.6 1.8c0 2.4-3.3 2.9-3.3 5.1"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <circle cx="28.4" cy="35.4" r="1.35" fill="currentColor" />
    </IllustrationFrame>
  );
}

/** 403：挂锁 —— 「门在那儿，钥匙不在你这儿」。 */
function ForbiddenGlyph() {
  return (
    <IllustrationFrame>
      <rect
        x="20.5"
        y="29"
        width="23"
        height="17"
        rx="3.5"
        stroke="currentColor"
        strokeWidth="2.6"
      />
      <path
        d="M25.5 29v-4.2a6.5 6.5 0 0 1 13 0V29"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <circle cx="32" cy="36.4" r="2.5" fill="currentColor" />
      <path d="M32 38.6v3.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </IllustrationFrame>
  );
}

/** 500：机架 + 击穿闪电 —— 「服务端出事了」，与 403 的静态锁明确区分。 */
function ServerErrorGlyph() {
  return (
    <IllustrationFrame>
      <rect x="15.5" y="18" width="25" height="8.5" rx="2.5" stroke="currentColor" strokeWidth="2.4" />
      <rect x="15.5" y="30.5" width="25" height="8.5" rx="2.5" stroke="currentColor" strokeWidth="2.4" />
      <circle cx="21" cy="22.2" r="1.5" fill="currentColor" />
      <circle cx="21" cy="34.7" r="1.5" fill="currentColor" />
      <path
        d="M48 20.5 41.5 33H48L41.5 46"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IllustrationFrame>
  );
}

/** 通用 error：叹号圆环 —— 与 500 的机架区分，用于「非 HTTP 状态码」的故障。 */
function ErrorGlyph() {
  return (
    <IllustrationFrame>
      <circle cx="32" cy="32" r="21.5" stroke="currentColor" strokeWidth="2.6" />
      <path d="M32 20.5v14.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      <circle cx="32" cy="42" r="2" fill="currentColor" />
    </IllustrationFrame>
  );
}

/** warning：三角叹号 —— chunk 失效/发版提示与网络断开共用。 */
function WarningTriangleGlyph() {
  return (
    <IllustrationFrame>
      <path
        d="M32 13 55 50H9L32 13Z"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinejoin="round"
      />
      <path d="M32 25.5v11" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
      <circle cx="32" cy="42.5" r="1.9" fill="currentColor" />
    </IllustrationFrame>
  );
}

function InfoGlyph() {
  return (
    <IllustrationFrame>
      <circle cx="32" cy="32" r="21.5" stroke="currentColor" strokeWidth="2.6" />
      <circle cx="32" cy="22.5" r="2" fill="currentColor" />
      <path d="M32 28.5v13" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
    </IllustrationFrame>
  );
}

function SuccessGlyph() {
  return (
    <IllustrationFrame>
      <circle cx="32" cy="32" r="21.5" stroke="currentColor" strokeWidth="2.6" />
      <path
        d="M23 32.5 29.5 39 41 25.5"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IllustrationFrame>
  );
}

/** 状态 → 插画。默认导出/默认尺寸 64px（整页面板）；ErrorState 的小 glyph 不走这里。 */
export function ResultIllustration({ status = 'error' }: { status?: ResultStatus }) {
  switch (status) {
    case '403':
      return <ForbiddenGlyph />;
    case '404':
      return <NotFoundGlyph />;
    case '500':
      return <ServerErrorGlyph />;
    case 'warning':
      return <WarningTriangleGlyph />;
    case 'info':
      return <InfoGlyph />;
    case 'success':
      return <SuccessGlyph />;
    default:
      return <ErrorGlyph />;
  }
}

export interface ResultStatusPageProps {
  /** 语义类别。`403/404/500` 直接对应路由/HTTP 状态码。默认 `error`。 */
  status?: ResultStatus;
  /** 主标题（调用点传已翻译的文案；本组件不做任何 t() 取键）。 */
  title: ReactNode;
  /** 说明文案，接受富节点（调用点常传 antd Typography / 二级文案块）。 */
  description?: ReactNode;
  /** 动作区（通常是一到两个 antd Button）。 */
  actions?: ReactNode;
  /**
   * 便捷重试：传了就在动作区渲染一个 `acf-fb-btn` 主按钮。
   * 与 `actions` 二选一；`actions` 优先（调用点要放多个按钮时用 actions）。
   */
  onRetry?: () => void;
  retryLabel?: string;
  retrying?: boolean;
  /** 动作区右侧的附加节点（较少用）。 */
  extra?: ReactNode;
  /**description 与 actions 之间的自定义内容（如技术详情折叠面板）。 */
  children?: ReactNode;
  /** 面板的 data-testid，供 e2e/单测定位。 */
  testId?: string;
  className?: string;
  /** 面板高度（默认 `lg`，整页用）。 */
  size?: 'sm' | 'md' | 'lg';
  /** 插画尺寸（px，作用于 1em 缩放的字号）。默认 64。 */
  iconSize?: number;
  /** 挂载即把焦点落到面板上（失败类默认 true）。 */
  focusOnMount?: boolean;
}

/**
 * ResultStatusPage —— 整页状态面板（错误边界 / 全局兜底 / 路由门控共用）。
 *
 * a11y 契约：
 *   · 失败类状态渲染 `role="alert"` + `aria-live="assertive"`（屏幕阅读器立即播报）；
 *     非失败类回落 `role="status"` + `polite`；
 *   · 失败类挂载即把焦点移到面板容器（`tabIndex={-1}`），键盘/读屏用户不必
 *     在整页范围内找错误提示；容器本身无可见焦点环（不是可交互控件）。
 *   · 插画是装饰（StateBlock 的 icon 槽位固定 `aria-hidden`），语义只由标题承载。
 */
export function ResultStatusPage({
  status = 'error',
  title,
  description,
  actions,
  onRetry,
  retryLabel = 'Retry',
  retrying = false,
  extra,
  children,
  testId,
  className,
  size = 'lg',
  iconSize = 64,
  focusOnMount,
}: ResultStatusPageProps) {
  const isFailure = RESULT_IS_FAILURE[status];
  const shouldFocus = focusOnMount ?? isFailure;
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!shouldFocus) return;
    anchorRef.current?.focus();
  }, [shouldFocus]);

  const retryAction = onRetry ? (
    <button
      type="button"
      className="acf-fb-btn acf-fb-btn--primary"
      onClick={onRetry}
      disabled={retrying}
      aria-busy={retrying ? 'true' : undefined}
    >
      {retrying && <span className="acf-fb-btn__spinner" aria-hidden="true" />}
      <span>{retryLabel}</span>
    </button>
  ) : undefined;

  const iconStyle: CSSProperties = { fontSize: iconSize };

  return (
    <div
      ref={anchorRef}
      tabIndex={-1}
      data-result-status={status}
      data-testid={testId}
      className={className}
      style={{ width: '100%', outline: 'none' }}
    >
      <StateBlock
        className="acf-fb-error acf-result-page"
        tone={RESULT_TONE[status]}
        size={size}
        role={isFailure ? 'alert' : 'status'}
        ariaLive={isFailure ? 'assertive' : 'polite'}
        dataKind={`result-${status}`}
        icon={<ResultIllustration status={status} />}
        iconStyle={iconStyle}
        title={title}
        description={description}
        actions={actions ?? retryAction}
        extra={extra}
      >
        {children}
      </StateBlock>
    </div>
  );
}

export default ErrorState;
