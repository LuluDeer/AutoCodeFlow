/**
 * R102-P3：高危 Popconfirm 统一确认入口（Promise<boolean>、单次 settle、默认 danger）。
 *
 * 约定（与 utils/confirmDanger.ts 同源）：
 * - 返回 Promise<boolean>：确认 true / 取消 false；**单次 settle**，重复回调不再改结果；
 * - 走 antd Popconfirm（经 ConfigProvider 注入当前明暗主题与 antd locale），
 *   **不用** window.confirm；锚点取触发按钮（event.currentTarget / anchor），弹层贴在该按钮下方；
 * - 确认按钮默认按破坏性语义呈现（okButtonProps.danger = true），danger: false 可关闭；
 *   文案由调用方经 i18n 的 t() 传入，本模块不引入任何硬编码界面串；
 * - 异常 / 无 DOM 环境 fail-closed：resolve(false)，绝不挂起、不回落 window.confirm；
 * - 同一时刻只保留一个确认弹层（新调用先以 false 结束旧的）；锚点从文档移除时自动取消。
 */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, Popconfirm } from 'antd';
import type { ButtonProps, PopconfirmProps } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import enUS from 'antd/locale/en_US';
import i18n from '../i18n';
import { buildAntdTheme } from '../theme/ThemeProviders';
import { selectResolvedTheme, useThemeStore } from '../theme/store';

export interface DangerPopconfirmOptions {
  title: ReactNode;
  description?: ReactNode;
  okText?: ReactNode;
  cancelText?: ReactNode;
  /** 是否按破坏性操作语义呈现确认按钮；默认 true。 */
  danger?: boolean;
  icon?: ReactNode;
  placement?: PopconfirmProps['placement'];
  okButtonProps?: ButtonProps;
  cancelButtonProps?: ButtonProps;
  /** 触发锚点元素（优先用 event.currentTarget）。 */
  anchor?: Element | null;
  /** 触发事件：取 currentTarget 作为锚点。 */
  event?: { currentTarget?: EventTarget | null } | null;
  /** 测试注入：弹层挂载容器（默认 document.body）。 */
  getContainer?: () => HTMLElement;
  /** 测试注入：覆盖解析出的主题。 */
  theme?: 'light' | 'dark';
  /** 测试注入：覆盖 antd locale。 */
  locale?: 'zh' | 'en';
  /** R108-V1：opt-in 永久删除防误触——确认按钮无默认焦点，Enter 不触发确认，须显式点击。 */
  noDefaultButton?: boolean;
}

let activeCancel: (() => void) | null = null;
let activeCleanup: (() => void) | null = null;

/** 关闭当前未决的确认弹层（以 false 结束）；测试清理 / 路由切换可调用。 */
export function destroyActiveDangerPopconfirm(): void {
  activeCancel?.();
}

function resolveAnchor(opts: DangerPopconfirmOptions): Element | null {
  const fromEvent = opts.event?.currentTarget;
  if (fromEvent && typeof (fromEvent as Element).isConnected === 'boolean') {
    return fromEvent as Element;
  }
  if (opts.anchor) return opts.anchor;
  if (typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active && active !== document.body) return active;
  }
  return null;
}

function resolveTheme(opts: DangerPopconfirmOptions): 'light' | 'dark' {
  if (opts.theme) return opts.theme;
  try {
    return selectResolvedTheme(useThemeStore.getState());
  } catch {
    return 'light';
  }
}

function resolveLocale(opts: DangerPopconfirmOptions): 'zh' | 'en' {
  if (opts.locale) return opts.locale;
  const language = typeof i18n?.language === 'string' ? i18n.language : 'zh';
  return language.startsWith('en') ? 'en' : 'zh';
}

function positionAt(container: HTMLElement, anchor: Element | null): void {
  let rect: { left: number; top: number; width: number; height: number; bottom?: number } | null = null;
  try {
    if (anchor && typeof (anchor as HTMLElement).getBoundingClientRect === 'function') {
      const r = (anchor as HTMLElement).getBoundingClientRect();
      if (r && (r.width || r.height || r.left || r.top)) rect = r;
    }
  } catch {
    rect = null;
  }
  if (rect) {
    container.style.left = `${Math.round(rect.left + rect.width / 2)}px`;
    container.style.top = `${Math.round(rect.bottom ?? rect.top + rect.height)}px`;
  } else {
    container.style.left = '50%';
    container.style.top = '50%';
  }
}

export function dangerPopconfirm(opts: DangerPopconfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      resolve(false);
      return;
    }
    // 单一实例：先以 false 结束上一个未决弹层。
    destroyActiveDangerPopconfirm();

    let settled = false;
    let cleaned = false;
    let root: ReturnType<typeof createRoot> | null = null;
    let container: HTMLElement | null = null;
    let observer: MutationObserver | null = null;

    const blockDefaultEnter = (event: KeyboardEvent) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      event.stopPropagation();
    };

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      observer?.disconnect();
      observer = null;
      if (container && opts.noDefaultButton) {
        container.removeEventListener('keydown', blockDefaultEnter, true);
      }
      if (activeCleanup === cleanup) activeCleanup = null;
      if (activeCancel === cancel) activeCancel = null;
      const rootToUnmount = root;
      const containerToRemove = container;
      root = null;
      container = null;
      // 不能在 React 事件回调里同步 unmount 自己的 root（React 会告警）——推迟一个宏任务。
      const run = () => {
        try {
          rootToUnmount?.unmount();
        } catch {
          /* 已卸载 */
        }
        containerToRemove?.remove();
      };
      if (typeof setTimeout === 'function') setTimeout(run, 0);
      else run();
    };

    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
      cleanup();
    };
    const cancel = () => settle(false);
    const confirm = () => settle(true);

    try {
      const anchor = resolveAnchor(opts);
      const host = opts.getContainer?.() ?? document.body;
      container = document.createElement('div');
      container.setAttribute('data-danger-popconfirm', '');
      if (opts.noDefaultButton) {
        container.setAttribute('data-no-default-button', '');
        container.addEventListener('keydown', blockDefaultEnter, true);
      }
      container.style.position = 'fixed';
      container.style.zIndex = '1060';
      container.style.width = '0';
      container.style.height = '0';
      positionAt(container, anchor);
      host.appendChild(container);

      const themeName = resolveTheme(opts);
      const localeName = resolveLocale(opts);
      const okButtonProps: ButtonProps = {
        danger: opts.danger !== false,
        ...(opts.noDefaultButton ? { autoFocus: false } : {}),
        ...(opts.okButtonProps ?? {}),
      };
      const cancelButtonProps: ButtonProps = {
        ...(opts.noDefaultButton ? { autoFocus: false } : {}),
        ...(opts.cancelButtonProps ?? {}),
      };
      root = createRoot(container, {
        onUncaughtError: () => settle(false),
      });
      activeCancel = cancel;
      activeCleanup = cleanup;

      root.render(
        createElement(
          ConfigProvider,
          { theme: buildAntdTheme(themeName), locale: localeName === 'en' ? enUS : zhCN },
          createElement(
            Popconfirm,
            {
              open: true,
              title: opts.title,
              description: opts.description,
              okText: opts.okText,
              cancelText: opts.cancelText,
              icon: opts.icon,
              placement: opts.placement ?? 'bottomRight',
              okButtonProps,
              cancelButtonProps,
              onConfirm: confirm,
              onCancel: cancel,
              onOpenChange: (next: boolean) => {
                if (!next) cancel();
              },
              getPopupContainer: () => container as HTMLElement,
            },
            createElement('span', {
              'aria-hidden': true,
              'data-danger-popconfirm-anchor': '',
              style: { display: 'inline-block', width: 0, height: 0 },
            }),
          ),
        ),
      );

      if (anchor && anchor.isConnected && typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(() => {
          if (!anchor.isConnected) cancel();
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }
    } catch {
      settle(false);
    }
  });
}
