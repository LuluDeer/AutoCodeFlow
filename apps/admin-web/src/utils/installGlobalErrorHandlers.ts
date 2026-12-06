/**
 * DEEP-AUDIT D3-F-P2-1（2026-09-22）：全局未捕获异常兜底聚合。
 *
 * 背景：admin-web 此前全仓没有 window 'error' / 'unhandledrejection' 监听——
 * React 事件回调、SSE onmessage、setTimeout/Promise 链里抛出的未捕获异常/
 * rejection 只进浏览器 console，现场排障时只有用户口述。本模块在入口注册一对
 * 全局监听，把两类兜底事件聚合为带上下文的 console.error，便于抓现场：
 *
 *   - window 'error'（未捕获同步异常）：message + 文件/行列号 + error 对象摘要
 *   - window 'unhandledrejection'（未 catch 的 Promise rejection）：reason 摘要
 *
 * GLOBAL-ERROR-UI（本轮）：console 聚合在「启动早期 / React 未挂载」时没有任何
 * 可见 UI——ErrorBoundary 尚未接管，用户只会看到白屏。现补一个零依赖的纯 DOM
 * role=alert 横幅：只在 ErrorBoundary 未接管时创建，单例去重、可关闭，文案固定，
 * 不引入 antd / i18n / React context（这些在启动早期不可用或本身就是故障链路）。
 *
 * 纪律：
 *   - 不吞事件、不调用 preventDefault/stopImmediatePropagation——浏览器默认
 *     红叉/unhandled 行为保持不变，本监听只做「额外聚合 + 可视兜底」，不改应用语义。
 *   - 幂等：重复 install 不叠加监听器（模块级已装标记）。
 *   - 返回 uninstall() 仅供测试清理；生产入口只 install、不 uninstall。
 */

export interface InstalledGlobalErrorHandlers {
  /** 移除本模块注册的两个全局监听（测试用）。 */
  uninstall(): void;
}

let installed = false;

/** 把 unknown reason 收成 console 可序列化的摘要（Error 不直接打，避免循环引用/大对象刷屏）。 */
function summarizeReason(reason: unknown): unknown {
  if (reason instanceof Error) {
    return { name: reason.name, message: reason.message, stack: reason.stack };
  }
  return reason;
}

/** 兜底横幅的 DOM 标识（测试与人工排查用）：data-testid="global-error-banner"。 */
const BANNER_TEST_ID = 'global-error-banner';
/** 通用中文兜底文案：不新增 locale key（启动早期 i18n 可能尚未就绪）。 */
const BANNER_MESSAGE = '页面加载出错，请刷新页面重试。';

/** 当前存活的兜底横幅；单例 + 关掉后置空 => 同类错误不堆叠、关闭后可再次出现。 */
let bannerEl: HTMLDivElement | null = null;

/**
 * React ErrorBoundary 是否已接管页面。
 *
 * - 启动早期：#root 空 / 不存在 ⇒ ErrorBoundary 不可能接管 ⇒ 需要 DOM 兜底。
 * - 挂载后：渲染期错误由 react-error-boundary 捕获，渲染 ErrorFallback（内部
 *   role=alert）或 RouteErrorBoundary 的整页错误态（data-result-status=error/500）。
 *   此时页面上已有可见错误 UI，再堆横幅既重复又干扰，故跳过。
 *
 * 选择器只引用稳定 DOM 契约（来自 components/feedback/ErrorState.tsx 的
 * ResultStatusPage），不 import React 组件本身。
 */
function errorBoundaryHasTakenOver(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.getElementById('root');
  if (!root || root.childNodes.length === 0) return false;
  return !!document.querySelector(
    '[data-testid="error-fallback"], [data-result-status="error"], [data-result-status="500"]',
  );
}

/**
 * 创建一个 fixed 定位、role=alert 的轻量 DOM 横幅。
 * 零依赖：只用 document.createElement / addEventListener，不碰 antd / React。
 *
 * 去重语义：横幅是单例——只要当前还有横幅在文档中，任何后续 error /
 * unhandledrejection 都不会再创建第二张；关闭（移除 DOM）后再次触发可重新出现。
 */
function showFallbackBanner(): void {
  if (typeof document === 'undefined') return;
  if (errorBoundaryHasTakenOver()) return;
  if (bannerEl && bannerEl.isConnected) return;

  const banner = document.createElement('div');
  banner.setAttribute('role', 'alert');
  banner.setAttribute('aria-atomic', 'true');
  banner.dataset.testid = BANNER_TEST_ID;
  banner.style.cssText = [
    'position:fixed',
    'top:12px',
    'left:50%',
    'transform:translateX(-50%)',
    'z-index:2147483647',
    'box-sizing:border-box',
    'max-width:min(92vw,560px)',
    'width:max-content',
    'padding:10px 12px',
    'display:flex',
    'align-items:center',
    'gap:12px',
    'border:1px solid #ffa39e',
    'border-radius:8px',
    'background:#fff1f0',
    'color:#a8071a',
    'box-shadow:0 4px 16px rgba(0,0,0,.15)',
    'font:14px/1.5 system-ui,sans-serif',
  ].join(';');

  const text = document.createElement('span');
  text.textContent = BANNER_MESSAGE;
  banner.appendChild(text);

  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', '关闭错误提示');
  close.style.cssText = [
    'margin-left:auto',
    'flex:none',
    'border:0',
    'background:transparent',
    'color:inherit',
    'font:inherit',
    'font-size:16px',
    'line-height:1',
    'padding:0 4px',
    'cursor:pointer',
  ].join(';');
  close.addEventListener('click', () => {
    banner.remove();
    if (bannerEl === banner) bannerEl = null;
  });
  banner.appendChild(close);

  (document.body ?? document.documentElement).appendChild(banner);
  bannerEl = banner;
}

/** 仅测试用：拆掉兜底横幅，避免跨用例污染（与 uninstall 一起调用）。 */
function removeFallbackBanner(): void {
  bannerEl?.remove();
  bannerEl = null;
}

/**
 * 在 window 上注册全局 'error' / 'unhandledrejection' 聚合监听。
 * 重复调用幂等（已装则返回空 uninstall）。返回值用于测试拆除。
 */
export function installGlobalErrorHandlers(): InstalledGlobalErrorHandlers {
  if (installed) return { uninstall() {} };

  const onError = (event: ErrorEvent): void => {
    console.error('[admin-web][unhandled-error]', event.message || '(no message)', {
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
      error: summarizeReason(event.error),
    });
    showFallbackBanner();
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    console.error(
      '[admin-web][unhandled-rejection]',
      summarizeReason(event.reason),
    );
    showFallbackBanner();
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);
  installed = true;

  return {
    uninstall(): void {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      removeFallbackBanner();
      installed = false;
    },
  };
}
