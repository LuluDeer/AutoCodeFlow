/**
 * DEEP-AUDIT D3-F-P2-1（2026-09-22）：全局未捕获异常兜底聚合的回归守卫。
 *
 * 钉三件事：
 *  ① installGlobalErrorHandlers() 真的在 window 上注册了两个全局监听——
 *     合成派发 'error' / 'unhandledrejection' 事件后，console.error 收到
 *     带上下文（文件/行列、reason 摘要）的聚合输出；
 *  ② 幂等：重复 install 不叠加监听（同一次事件只聚合一次）；
 *  ③ main.tsx 入口确实接线了（源扫描守卫，防止接线被删/移到别处后无声退化）；
 *  ④ GLOBAL-ERROR-UI：无可见 UI 的 console 兜底不再"只进控制台"——error /
 *     unhandledrejection 在 ErrorBoundary 未接管时创建 role=alert 的纯 DOM 横幅，
 *     重复错误去重、关闭后可再次出现；ErrorBoundary 已渲染错误面板时不叠加。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  installGlobalErrorHandlers,
  type InstalledGlobalErrorHandlers,
} from '../utils/installGlobalErrorHandlers';

let installedHandle: InstalledGlobalErrorHandlers | null = null;
let consoleSpy: ReturnType<typeof vi.spyOn> | null = null;

afterEach(() => {
  installedHandle?.uninstall();
  installedHandle = null;
  consoleSpy?.mockRestore();
  consoleSpy = null;
});

function spyConsoleError() {
  consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
}

describe('D3-F-P2-1: 全局未捕获异常兜底聚合', () => {
  it("注册了 window 'error' 监听：未捕获异常聚合为带上下文的 console.error", () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();

    const err = new Error('boom-from-test');
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'Uncaught Error: boom-from-test',
        filename: 'app.js',
        lineno: 42,
        colno: 7,
        error: err,
      }),
    );

    expect(consoleSpy).toHaveBeenCalledWith(
      '[admin-web][unhandled-error]',
      'Uncaught Error: boom-from-test',
      expect.objectContaining({
        filename: 'app.js',
        lineno: 42,
        colno: 7,
        error: expect.objectContaining({ message: 'boom-from-test' }),
      }),
    );
  });

  it("注册了 window 'unhandledrejection' 监听：reason 摘要进 console.error", () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();

    window.dispatchEvent(
      new PromiseRejectionEvent('unhandledrejection', {
        reason: new Error('async-nope'),
        promise: Promise.resolve(),
      }),
    );

    expect(consoleSpy).toHaveBeenCalledWith(
      '[admin-web][unhandled-rejection]',
      expect.objectContaining({ name: 'Error', message: 'async-nope' }),
    );
  });

  it('非 Error 的 rejection reason（字符串/对象）原样聚合，不崩', () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();

    window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { reason: 'raw-string-reject', promise: Promise.resolve() }));
    expect(consoleSpy).toHaveBeenCalledWith('[admin-web][unhandled-rejection]', 'raw-string-reject');
  });

  it('幂等：重复 install 不叠加监听，同一事件只聚合一次', () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();
    installGlobalErrorHandlers(); // 二次调用

    window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { reason: 'once', promise: Promise.resolve() }));

    const calls = consoleSpy?.mock.calls.filter(
      (c: unknown[]) => c[0] === '[admin-web][unhandled-rejection]',
    );
    expect(calls?.length).toBe(1);
  });

  it('uninstall 后监听移除：不再聚合', () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();
    installedHandle.uninstall();
    installedHandle = null;

    window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { reason: 'gone', promise: Promise.resolve() }));
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it('入口守卫：main.tsx 在渲染前接线 installGlobalErrorHandlers', () => {
    const mainSrc = readFileSync(join(__dirname, '..', 'main.tsx'), 'utf8');
    expect(mainSrc).toMatch(
      /import\s*{\s*installGlobalErrorHandlers\s*}\s*from\s*['"]\.\/utils\/installGlobalErrorHandlers['"]/,
    );
    expect(mainSrc).toMatch(/installGlobalErrorHandlers\(\)/);
  });

  // ── GLOBAL-ERROR-UI 反证：启动早期（React 未挂载）必须有可见兜底 ─────────────
  // 只用原生 DOM 事件/选择器，不引入 @testing-library/react 或 antd——
  // 这正是「React/主题栈不可用时仍要能报警」这一前提的镜像测试。
  function banners(): HTMLElement[] {
    return Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="global-error-banner"]'),
    );
  }

  function dispatchBootError(message: string): void {
    window.dispatchEvent(
      new ErrorEvent('error', {
        message,
        filename: 'boot.js',
        lineno: 1,
        colno: 1,
        error: new Error(message),
      }),
    );
  }

  it("未捕获 error ⇒ 出现 role=alert 的纯 DOM 兜底横幅（含「刷新」文案）", () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();

    expect(banners()).toHaveLength(0);
    dispatchBootError('boot-boom');

    const shown = banners();
    expect(shown).toHaveLength(1);
    expect(shown[0].getAttribute('role')).toBe('alert');
    expect(shown[0].textContent).toContain('刷新');
  });

  it('unhandledrejection 同样触发兜底横幅', () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();

    window.dispatchEvent(
      new PromiseRejectionEvent('unhandledrejection', {
        reason: new Error('async-boot-boom'),
        promise: Promise.resolve(),
      }),
    );

    const shown = banners();
    expect(shown).toHaveLength(1);
    expect(shown[0].getAttribute('role')).toBe('alert');
  });

  it('重复同类错误去重：连续多次 error/rejection 不堆叠横幅', () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();

    dispatchBootError('same-1');
    dispatchBootError('same-2');
    window.dispatchEvent(
      new PromiseRejectionEvent('unhandledrejection', {
        reason: new Error('same-3'),
        promise: Promise.resolve(),
      }),
    );

    expect(banners()).toHaveLength(1);
  });

  it('关闭横幅后再次 error ⇒ 横幅重新出现', () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();

    dispatchBootError('first');
    const closeButton = banners()[0]!.querySelector('button')!;
    closeButton.click();
    expect(banners()).toHaveLength(0);

    dispatchBootError('second');
    expect(banners()).toHaveLength(1);
  });

  it('ErrorBoundary 已渲染错误面板时不再叠加 DOM 横幅', () => {
    spyConsoleError();
    installedHandle = installGlobalErrorHandlers();

    const root = document.createElement('div');
    root.id = 'root';
    const fallback = document.createElement('div');
    fallback.setAttribute('data-testid', 'error-fallback');
    fallback.setAttribute('role', 'alert');
    root.appendChild(fallback);
    document.body.appendChild(root);

    try {
      dispatchBootError('boundary-already-shown');
      expect(banners()).toHaveLength(0);
    } finally {
      root.remove();
    }
  });
});
