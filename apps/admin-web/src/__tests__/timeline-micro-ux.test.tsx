/**
 * 工作台时间线微交互与流式动效组件单测：
 * - `LiveElapsedTimer`：实时跳表格式（<60s / >=60s / >=1h）、tabular-nums、完成后静止、严格 clearInterval 防泄漏；
 * - `ThinkingProcessAccordion`：流式脉冲 + 实时跳表、完成自动收拢、grid-template-rows 显式过渡展开/收起、双语与 reduced-motion；
 * - `ScrollToBottomPill`：显式 transform/opacity 上浮淡入淡出、未读徽标、流式态指示、隐藏态 pointer-events: none 零遮挡、双语与 reduced-motion；
 * - 源码静态自检：3 个组件零 `transition: all`、零硬编码 hex 色值、含 `prefers-reduced-motion` 降级。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import LiveElapsedTimer from '../components/workbench/LiveElapsedTimer';
import ThinkingProcessAccordion from '../components/workbench/ThinkingProcessAccordion';
import ScrollToBottomPill from '../components/workbench/ScrollToBottomPill';

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');

function mockReducedMotion(reduced: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) =>
      ({
        matches: reduced && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  });
}

beforeEach(async () => {
  mockReducedMotion(false);
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalMatchMedia) {
    Object.defineProperty(window, 'matchMedia', originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, 'matchMedia');
  }
  await setLanguage('zh');
});

describe('LiveElapsedTimer', () => {
  it('运行态使用单一 setInterval 平滑递增并在 60s/1h 正确切换格式', () => {
    vi.useFakeTimers();
    const base = new Date('2026-12-26T10:00:00.000Z').getTime();
    vi.setSystemTime(base);

    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

    const { unmount } = render(<LiveElapsedTimer startedAt={base} running />);
    const el = screen.getByTestId('live-elapsed-timer');

    expect(el.textContent).toBe('0.0s');
    expect(el.style.fontVariantNumeric).toBe('tabular-nums');
    expect(el.getAttribute('data-running')).toBe('true');
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(3200);
    });
    expect(el.textContent).toBe('3.2s');

    act(() => {
      vi.advanceTimersByTime(9200);
    });
    expect(el.textContent).toBe('12.4s');

    // 跨越 60s 边界：不再出现 60.0s，直接切为 MM:SS
    act(() => {
      vi.advanceTimersByTime(71_600);
    });
    expect(el.textContent).toBe('01:24');

    // 超过 1 小时展示 HH:MM:SS
    act(() => {
      vi.advanceTimersByTime(3_581_000);
    });
    expect(el.textContent).toBe('01:01:05');

    // 卸载时严格清理定时器防泄漏
    unmount();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('完成态静止展示精确总耗时且不创建定时器（支持 ISO string / Date / number）', () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(window, 'setInterval');

    const { rerender } = render(
      <LiveElapsedTimer
        startedAt="2026-12-26T10:00:00.000Z"
        finishedAt="2026-12-26T10:00:04.800Z"
        running={false}
      />,
    );
    const el = screen.getByTestId('live-elapsed-timer');
    expect(el.textContent).toBe('4.8s');
    expect(el.getAttribute('data-running')).toBe('false');
    expect(el.getAttribute('aria-label')).toBe('总耗时 4.8s');
    expect(setIntervalSpy).not.toHaveBeenCalled();

    rerender(
      <LiveElapsedTimer
        startedAt={new Date('2026-12-26T10:00:00.000Z')}
        finishedAt={new Date('2026-12-26T10:01:24.000Z')}
      />,
    );
    expect(el.textContent).toBe('01:24');
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it('从 running=true 切换为 false 时冻结显示并清理定时器，负差值安全归零', async () => {
    vi.useFakeTimers();
    const base = 1_700_000_000_000;
    vi.setSystemTime(base);

    const { rerender } = render(<LiveElapsedTimer startedAt={base} running />);
    const el = screen.getByTestId('live-elapsed-timer');

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(el.textContent).toBe('2.5s');

    rerender(<LiveElapsedTimer startedAt={base} running={false} />);
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(el.textContent).toBe('2.5s');

    // 时钟回拨（finishedAt < startedAt）归零不出现负号
    rerender(<LiveElapsedTimer startedAt={base + 5000} finishedAt={base} running={false} />);
    expect(el.textContent).toBe('0.0s');

    await act(async () => {
      await setLanguage('en');
    });
    expect(el.getAttribute('aria-label')).toBe('Total duration 0.0s');
  });
});

describe('ThinkingProcessAccordion', () => {
  it('流式态展示脉冲与实时跳表，完成后自动收拢为柔和摘要并支持 grid-template-rows 展开收起', () => {
    vi.useFakeTimers();
    const base = new Date('2026-12-26T12:00:00.000Z').getTime();
    vi.setSystemTime(base);

    const { rerender } = render(
      <ThinkingProcessAccordion
        content="先检查构建日志，定位缺失字段。"
        streaming
        startedAt={base}
      />,
    );

    const root = screen.getByTestId('thinking-process-accordion');
    const trigger = screen.getByTestId('thinking-process-accordion-trigger');
    const summary = screen.getByTestId('thinking-process-accordion-summary');
    const panel = screen.getByTestId('thinking-process-accordion-panel');

    expect(root.getAttribute('data-streaming')).toBe('true');
    expect(screen.getByTestId('thinking-process-accordion-pulse')).toBeTruthy();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(panel.style.gridTemplateRows).toBe('1fr');
    expect(panel.style.opacity).toBe('1');
    expect(panel.style.transition).toContain('grid-template-rows 200ms cubic-bezier(0.16, 1, 0.3, 1)');
    expect(panel.style.transition).toContain('opacity 180ms');
    expect(panel.style.transition).not.toContain('all');
    const injectedStyle = document.getElementById('acf-thinking-process-accordion-style');
    expect(injectedStyle?.textContent).toContain(
      'grid-template-rows 200ms cubic-bezier(0.16, 1, 0.3, 1), opacity 180ms ease',
    );

    act(() => {
      vi.advanceTimersByTime(3200);
    });
    expect(summary.textContent).toBe('正在思考 · 3.2s');

    // 流式推理结束 → 自动收拢为一行柔和摘要
    rerender(
      <ThinkingProcessAccordion
        content="先检查构建日志，定位缺失字段。"
        streaming={false}
        durationMs={4800}
      />,
    );

    expect(root.getAttribute('data-streaming')).toBe('false');
    expect(screen.queryByTestId('thinking-process-accordion-pulse')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(panel.style.gridTemplateRows).toBe('0fr');
    expect(panel.style.opacity).toBe('0');
    expect(summary.textContent).toBe('已思考 4.8s · 展开推理过程');

    // 点击展开
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(panel.style.gridTemplateRows).toBe('1fr');
    expect(panel.style.opacity).toBe('1');
    expect(summary.textContent).toBe('已思考 4.8s · 收起推理过程');
    expect(screen.getByTestId('thinking-process-accordion-content').textContent).toContain(
      '先检查构建日志',
    );

    // 再次点击收起
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(panel.style.gridTemplateRows).toBe('0fr');
    expect(panel.style.opacity).toBe('0');
    expect(summary.textContent).toBe('已思考 4.8s · 展开推理过程');
  });

  it('支持英文双语切换、defaultExpanded 及空完成态不渲染', async () => {
    await act(async () => {
      await setLanguage('en');
    });

    const empty = render(<ThinkingProcessAccordion content="   " streaming={false} />);
    expect(empty.container.firstChild).toBeNull();
    empty.unmount();

    render(
      <ThinkingProcessAccordion
        content="Checking schema constraints."
        streaming={false}
        durationMs={4800}
        defaultExpanded
      />,
    );
    expect(screen.getByTestId('thinking-process-accordion-trigger').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('thinking-process-accordion-summary').textContent).toBe(
      'Thought for 4.8s · Hide reasoning',
    );
  });

  it('未传 durationMs 时流式结束自动保留已测耗时，空内容流式态展示占位文案', () => {
    vi.useFakeTimers();
    const base = new Date('2026-12-26T12:10:00.000Z').getTime();
    vi.setSystemTime(base);

    const { rerender } = render(<ThinkingProcessAccordion content="" streaming />);
    expect(screen.getByTestId('thinking-process-accordion-content').textContent).toContain(
      '正在组织推理步骤',
    );

    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(screen.getByTestId('thinking-process-accordion-summary').textContent).toBe(
      '正在思考 · 3.5s',
    );

    rerender(<ThinkingProcessAccordion content="已定位根因。" streaming={false} />);
    expect(screen.getByTestId('thinking-process-accordion-summary').textContent).toBe(
      '已思考 3.5s · 展开推理过程',
    );
    expect(screen.getByTestId('thinking-process-accordion-trigger').getAttribute('aria-expanded')).toBe(
      'false',
    );
  });

  it('尊重 prefers-reduced-motion：关闭过渡与脉冲动画', () => {
    mockReducedMotion(true);
    render(<ThinkingProcessAccordion content="分析依赖图" streaming />);

    const panel = screen.getByTestId('thinking-process-accordion-panel');
    expect(panel.style.transition).toBe('none');

    const pulse = screen.getByTestId('thinking-process-accordion-pulse');
    expect(pulse.querySelector('.acf-thinking-pulse-ring')).toBeNull();
    expect(pulse.querySelector('.acf-thinking-pulse-core')).toBeNull();
  });
});

describe('ScrollToBottomPill', () => {
  it('隐藏态施加 pointer-events: none 零点击遮挡，显现态以 transform+opacity 上浮并响应点击', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <ScrollToBottomPill visible={false} unreadCount={0} onClick={onClick} />,
    );

    const wrap = screen.getByTestId('scroll-to-bottom-pill-wrapper');
    const btn = screen.getByTestId('scroll-to-bottom-pill');

    expect(wrap.getAttribute('data-visible')).toBe('false');
    expect(wrap.getAttribute('aria-hidden')).toBe('true');
    expect(wrap.style.opacity).toBe('0');
    expect(wrap.style.pointerEvents).toBe('none');
    expect(wrap.style.transition).toContain('transform');
    expect(wrap.style.transition).toContain('opacity');
    expect(wrap.style.transition).not.toContain('all');
    expect(btn.style.pointerEvents).toBe('none');
    expect(btn.tabIndex).toBe(-1);

    // 隐藏态即便被派发点击也不触发回调
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();

    // 离开底部浮现
    rerender(<ScrollToBottomPill visible unreadCount={3} onClick={onClick} />);
    expect(wrap.getAttribute('data-visible')).toBe('true');
    expect(wrap.getAttribute('aria-hidden')).toBe('false');
    expect(wrap.style.opacity).toBe('1');
    expect(wrap.style.pointerEvents).toBe('auto');
    expect(btn.style.pointerEvents).toBe('auto');
    expect(btn.tabIndex).toBe(0);
    expect(screen.getByTestId('scroll-to-bottom-pill-badge').textContent).toBe('3');
    expect(screen.getByTestId('scroll-to-bottom-pill-label').textContent).toBe(
      '3 条新动态 · 回到底部',
    );

    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('支持大未读数 99+ 封顶、流式态指示与英文切换', async () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <ScrollToBottomPill visible unreadCount={128} onClick={onClick} />,
    );
    expect(screen.getByTestId('scroll-to-bottom-pill-badge').textContent).toBe('99+');
    expect(screen.getByTestId('scroll-to-bottom-pill-label').textContent).toBe(
      '99+ 条新动态 · 回到底部',
    );

    // 无未读但处于流式态：展示流式点 + 「正在回复 · 回到底部」
    rerender(<ScrollToBottomPill visible unreadCount={0} streaming onClick={onClick} />);
    expect(screen.queryByTestId('scroll-to-bottom-pill-badge')).toBeNull();
    expect(screen.getByTestId('scroll-to-bottom-pill-live-dot')).toBeTruthy();
    expect(screen.getByTestId('scroll-to-bottom-pill-label').textContent).toBe(
      '正在回复 · 回到底部',
    );

    await act(async () => {
      await setLanguage('en');
    });
    expect(screen.getByTestId('scroll-to-bottom-pill-label').textContent).toBe(
      'Streaming · Scroll to bottom',
    );

    rerender(<ScrollToBottomPill visible unreadCount={1} streaming={false} onClick={onClick} />);
    expect(screen.getByTestId('scroll-to-bottom-pill-label').textContent).toBe(
      '1 new update · Scroll to bottom',
    );

    rerender(<ScrollToBottomPill visible unreadCount={0} streaming={false} onClick={onClick} />);
    expect(screen.getByTestId('scroll-to-bottom-pill-label').textContent).toBe(
      'Scroll to bottom',
    );
  });

  it('尊重 prefers-reduced-motion：取消位移与过渡动效', () => {
    mockReducedMotion(true);
    render(<ScrollToBottomPill visible={false} streaming onClick={vi.fn()} />);

    const wrap = screen.getByTestId('scroll-to-bottom-pill-wrapper');
    expect(wrap.style.transition).toBe('none');
    expect(wrap.style.transform).toMatch(/^translateX\(-50%\) translateY\(0(?:px)?\) scale\(1\)$/);
    const liveDot = screen.getByTestId('scroll-to-bottom-pill-live-dot');
    expect(liveDot.className).not.toContain('acf-scroll-pill-live-dot');
  });
});

describe('时间线微交互组件静态守卫（无 transition: all / 无硬编码色值 / 含 reduced-motion）', () => {
  const componentFiles = [
    'LiveElapsedTimer.tsx',
    'ThinkingProcessAccordion.tsx',
    'ScrollToBottomPill.tsx',
  ];

  it.each(componentFiles)('%s 不包含 transition: all 与硬编码 hex 色值', (file) => {
    const raw = readFileSync(
      join(__dirname, '..', 'components', 'workbench', file),
      'utf-8',
    );
    const codeOnly = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(codeOnly).not.toMatch(/transition(?:-property)?\s*:\s*[^;\n]*\ball\b/i);
    expect(codeOnly).not.toMatch(/['"]#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})['"]/i);
    expect(codeOnly).not.toMatch(/\bt\(\s*['"]/);
  });

  it('动效组件注入样式均包含 @media (prefers-reduced-motion: reduce)', () => {
    for (const file of ['ThinkingProcessAccordion.tsx', 'ScrollToBottomPill.tsx']) {
      const src = readFileSync(
        join(__dirname, '..', 'components', 'workbench', file),
        'utf-8',
      );
      expect(src).toContain('@media (prefers-reduced-motion: reduce)');
    }
  });
});
