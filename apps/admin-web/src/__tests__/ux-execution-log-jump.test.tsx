/**
 * UX-OPT-5 回归测试：执行日志错误/告警计数胶囊、F8 一键跳转、搜索命中计数
 * 与双路径（LogWindow 虚拟化 >500 行 / <pre> ≤500 行）精确定位闪烁高亮。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ExecutionLogSection from '../components/ExecutionLogSection';
import LogWindow, { LOG_ROW_HEIGHT } from '../components/LogWindow';
import {
  buildLogLineIndex,
  LOG_FOCUS_FLASH_MS,
  stepCyclicIndex,
} from '../utils/log-line-index';
import type { TaskExecution } from '../api/tasks';
import { tasksApi } from '../api/tasks';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    execution: vi.fn(),
    executionLogs: vi.fn(),
    killExecution: vi.fn(),
    trigger: vi.fn(),
    analyzeExecution: vi.fn(),
    get: vi.fn(),
    executions: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
const originalScrollIntoView = Object.getOwnPropertyDescriptor(
  Element.prototype,
  'scrollIntoView',
);

function setReducedMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (q: string) =>
      ({
        matches: q.includes('prefers-reduced-motion') ? reduce : false,
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

function makeExecution(logs: string): TaskExecution {
  return {
    id: 'exec-ux5',
    taskId: 'task-ux5',
    taskName: 'ux5-demo',
    status: 'failed',
    triggerType: 'manual',
    logs,
    createdAt: '2026-12-26T10:00:00Z',
  } as unknown as TaskExecution;
}

function renderSection(logs: string) {
  return render(
    <ExecutionLogSection
      taskId="task-ux5"
      execId="exec-ux5"
      data={makeExecution(logs)}
      refresh={vi.fn()}
      isLive={false}
      onStreamStatusChange={vi.fn()}
      reconnectKey={0}
      runbookText={null}
      statusLabel="失败"
      onJumpToReport={vi.fn()}
    />,
  );
}

function anchorLogWindowLayout(el: HTMLElement, getLines: () => number, viewport = 500) {
  const state = { scrollTop: 0 };
  const maxScroll = () => Math.max(0, getLines() * LOG_ROW_HEIGHT - viewport);
  Object.defineProperty(el, 'clientHeight', {
    get: () => viewport,
    configurable: true,
  });
  Object.defineProperty(el, 'scrollHeight', {
    get: () => getLines() * LOG_ROW_HEIGHT,
    configurable: true,
  });
  Object.defineProperty(el, 'scrollTop', {
    get: () => state.scrollTop,
    set: (v: number) => {
      state.scrollTop = Math.max(0, Math.min(v, maxScroll()));
    },
    configurable: true,
  });
  return state;
}

beforeEach(() => {
  setReducedMotion(false);
  vi.mocked(tasksApi.executionLogs).mockReset();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  if (originalMatchMedia) {
    Object.defineProperty(window, 'matchMedia', originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, 'matchMedia');
  }
  if (originalScrollIntoView) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView);
  } else {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
  vi.restoreAllMocks();
});

describe('UX-OPT-5: buildLogLineIndex & stepCyclicIndex 单遍行索引器', () => {
  it('单遍扫描同步产出 errorLines、warnLines、searchMatchLines 与 totalLines（复用 logLevel 口径）', () => {
    const sample = [
      '2026-12-26 10:00:00 [INFO] boot sequence alpha',
      '2026-12-26 10:00:01 [ERROR] db timeout ALPHA',
      'plain line with error word inside (not a level)',
      'WARNING: retry scheduled for alpha',
      'ERRORS are ignored',
      '2026-12-26T10:00:02.123Z error fatal crash',
      '10:00:03,456 warn slow query',
      '',
    ].join('\n');

    const idx = buildLogLineIndex(sample, 'alpha');
    expect(idx.totalLines).toBe(sample.split('\n').length);
    expect(idx.errorLines).toEqual([1, 5]);
    expect(idx.warnLines).toEqual([3, 6]);
    // 大小写不敏感匹配第 0、1、3 行
    expect(idx.searchMatchLines).toEqual([0, 1, 3]);
  });

  it('空文本与空白搜索词安全返回零结果', () => {
    expect(buildLogLineIndex('', 'foo')).toEqual({
      totalLines: 0,
      errorLines: [],
      warnLines: [],
      searchMatchLines: [],
    });
    const idx = buildLogLineIndex('[ERROR] boom\n[WARN] care', '   ');
    expect(idx.totalLines).toBe(2);
    expect(idx.errorLines).toEqual([0]);
    expect(idx.warnLines).toEqual([1]);
    expect(idx.searchMatchLines).toEqual([]);
  });

  it('stepCyclicIndex 循环前/后步进边界完备', () => {
    expect(stepCyclicIndex(0, -1, 1)).toBe(-1);
    expect(stepCyclicIndex(3, -1, 1)).toBe(0);
    expect(stepCyclicIndex(3, -1, -1)).toBe(2);
    expect(stepCyclicIndex(3, 0, 1)).toBe(1);
    expect(stepCyclicIndex(3, 2, 1)).toBe(0);
    expect(stepCyclicIndex(3, 0, -1)).toBe(2);
    expect(stepCyclicIndex(1, 0, 1)).toBe(0);
    expect(stepCyclicIndex(1, 0, -1)).toBe(0);
  });
});

describe('UX-OPT-5: <pre> 路径（≤500 行）错误/告警胶囊、F8 跳转与搜索导航', () => {
  const SAMPLE_LOGS = [
    '2026-12-26 10:00:00 [INFO] step 1 retry-token',
    '2026-12-26 10:00:01 [ERROR] first failure retry-token',
    '2026-12-26 10:00:02 [WARN] first warning',
    'plain middle context line',
    '2026-12-26 10:00:03 [ERROR] second failure',
    '2026-12-26 10:00:04 [WARN] second warning retry-token',
    '2026-12-26 10:00:05 [INFO] done',
  ].join('\n');

  it('无 ERROR/WARN 时不渲染胶囊；有错误/告警时渲染计数胶囊与上下跳行按钮', () => {
    const { unmount } = renderSection('plain line 1\n[INFO] all good');
    expect(screen.queryByTestId('log-error-jump-group')).toBeNull();
    expect(screen.queryByTestId('log-warn-jump-group')).toBeNull();
    unmount();

    renderSection(SAMPLE_LOGS);
    expect(screen.getByTestId('log-error-pill').textContent).toContain('ERROR 2');
    expect(screen.getByTestId('log-warn-pill').textContent).toContain('WARN 2');
    expect(screen.getByTestId('log-error-prev')).toBeTruthy();
    expect(screen.getByTestId('log-error-next')).toBeTruthy();
    expect(screen.getByTestId('log-warn-prev')).toBeTruthy();
    expect(screen.getByTestId('log-warn-next')).toBeTruthy();
  });

  it('F8 / Shift+F8 与胶囊按钮循环跳转错误行，不切过滤、900ms 后清除闪烁、严格保持 pre.textContent === displayLogs', () => {
    vi.useFakeTimers();
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView');

    renderSection(SAMPLE_LOGS);
    const pre = screen.getByTestId('log-pre');
    expect(pre.textContent).toBe(SAMPLE_LOGS);

    // 首次 F8 → 跳到第 1 个错误（行 1）
    fireEvent.keyDown(window, { key: 'F8' });
    expect(screen.getByTestId('log-error-pos').textContent).toBe('1/2');
    const focused1 = pre.querySelector<HTMLElement>('.acf-log-line--focused');
    expect(focused1?.getAttribute('data-log-line')).toBe('1');
    expect(pre.textContent).toBe(SAMPLE_LOGS);
    expect(scrollSpy).toHaveBeenLastCalledWith({
      block: 'center',
      inline: 'nearest',
      behavior: 'smooth',
    });

    // 再次 F8 → 跳到第 2 个错误（行 4）
    fireEvent.keyDown(window, { key: 'F8' });
    expect(screen.getByTestId('log-error-pos').textContent).toBe('2/2');
    expect(pre.querySelector('.acf-log-line--focused')?.getAttribute('data-log-line')).toBe('4');
    expect(pre.textContent).toBe(SAMPLE_LOGS);

    // 再按 F8 → 循环回第 1 个错误（行 1）
    fireEvent.keyDown(window, { key: 'F8' });
    expect(screen.getByTestId('log-error-pos').textContent).toBe('1/2');
    expect(pre.querySelector('.acf-log-line--focused')?.getAttribute('data-log-line')).toBe('1');

    // Shift+F8 → 逆向循环到最后一个错误（行 4）
    fireEvent.keyDown(window, { key: 'F8', shiftKey: true });
    expect(screen.getByTestId('log-error-pos').textContent).toBe('2/2');
    expect(pre.querySelector('.acf-log-line--focused')?.getAttribute('data-log-line')).toBe('4');

    // 不切级别过滤、不触发服务端过滤请求
    expect(tasksApi.executionLogs).not.toHaveBeenCalled();

    // 900ms 闪烁结束后自动移除聚焦类
    act(() => {
      vi.advanceTimersByTime(LOG_FOCUS_FLASH_MS + 10);
    });
    expect(pre.querySelector('.acf-log-line--focused')).toBeNull();
    expect(pre.textContent).toBe(SAMPLE_LOGS);
  });

  it('prefers-reduced-motion 开启时 <pre> 滚动降级为 behavior: auto', () => {
    setReducedMotion(true);
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView');

    renderSection(SAMPLE_LOGS);
    fireEvent.click(screen.getByTestId('log-warn-pill'));

    const pre = screen.getByTestId('log-pre');
    expect(pre.querySelector('.acf-log-line--focused')?.getAttribute('data-log-line')).toBe('2');
    expect(scrollSpy).toHaveBeenLastCalledWith({
      block: 'center',
      inline: 'nearest',
      behavior: 'auto',
    });
    expect(pre.textContent).toBe(SAMPLE_LOGS);
  });

  it('搜索框输入关键词显示 k / total 计数，Enter / Shift+Enter 循环跳转命中行且保真 pre.textContent', () => {
    vi.useFakeTimers();
    renderSection(SAMPLE_LOGS);
    const pre = screen.getByTestId('log-pre');
    const input = screen.getByTestId('log-search-input');

    // 输入关键词并直接按 Enter：无需干等 300ms 防抖即可立即生效并定位到第 1 处（行 0）
    fireEvent.change(input, { target: { value: 'retry-token' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByTestId('log-search-counter').textContent).toBe('1 / 3');
    expect(pre.querySelector('.acf-log-line--focused')?.getAttribute('data-log-line')).toBe('0');
    expect(pre.textContent).toBe(SAMPLE_LOGS);

    // Enter → 第 2 处（行 1）
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('log-search-counter').textContent).toBe('2 / 3');
    expect(pre.querySelector('.acf-log-line--focused')?.getAttribute('data-log-line')).toBe('1');
    expect(pre.textContent).toBe(SAMPLE_LOGS);

    // Shift+Enter → 回到第 1 处（行 0），再 Shift+Enter → 循环到第 3 处（行 5）
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(screen.getByTestId('log-search-counter').textContent).toBe('1 / 3');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(screen.getByTestId('log-search-counter').textContent).toBe('3 / 3');
    expect(pre.querySelector('.acf-log-line--focused')?.getAttribute('data-log-line')).toBe('5');
    expect(pre.textContent).toBe(SAMPLE_LOGS);

    // 搜索无命中：显示 0 / 0 且上下按钮禁用
    fireEvent.change(input, { target: { value: 'no-such-token' } });
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByTestId('log-search-counter').textContent).toBe('0 / 0');
    expect((screen.getByTestId('log-search-prev') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('log-search-next') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('UX-OPT-5: LogWindow 虚拟化路径（>500 行）精确定位、闪烁与上翻 +N 新行提示', () => {
  function makeLargeLogs() {
    const lines = Array.from(
      { length: 620 },
      (_, i) => `2026-12-26 10:00:00 [INFO] row-${String(i).padStart(4, '0')}`,
    );
    lines[12] = '2026-12-26 10:00:01 [ERROR] early-err';
    lines[320] = '2026-12-26 10:00:02 [ERROR] mid-err';
    lines[590] = '2026-12-26 10:00:03 [ERROR] late-err';
    return lines.join('\n');
  }

  it('超过 500 行走 LogWindow：F8 跳转滚至目标行、挂 900ms .acf-log-line--focused 且不丢上下文', () => {
    vi.useFakeTimers();
    const largeLogs = makeLargeLogs();
    renderSection(largeLogs);

    const win = screen.getByTestId('log-window');
    const scrollToSpy = vi.fn();
    win.scrollTo = scrollToSpy;

    expect(screen.getByTestId('log-error-pill').textContent).toContain('ERROR 3');

    // F8 #1 → 第 12 行
    fireEvent.keyDown(window, { key: 'F8' });
    expect(screen.getByTestId('log-error-pos').textContent).toBe('1/3');
    expect(win.querySelector('[data-log-line="12"]')?.className).toContain('acf-log-line--focused');
    expect(scrollToSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ behavior: 'smooth' }),
    );

    // F8 #2 → 第 320 行（原本不在可视窗口内，跳转后必须进入窗口并带聚焦类）
    fireEvent.keyDown(window, { key: 'F8' });
    expect(screen.getByTestId('log-error-pos').textContent).toBe('2/3');
    const midRow = win.querySelector('[data-log-line="320"]');
    expect(midRow).toBeTruthy();
    expect(midRow?.textContent).toContain('mid-err');
    expect(midRow?.className).toContain('acf-log-line--focused');

    // F8 #3 → 第 590 行
    fireEvent.keyDown(window, { key: 'F8' });
    expect(screen.getByTestId('log-error-pos').textContent).toBe('3/3');
    expect(win.querySelector('[data-log-line="590"]')?.className).toContain('acf-log-line--focused');

    // 900ms 后闪烁类自动清除
    act(() => {
      vi.advanceTimersByTime(LOG_FOCUS_FLASH_MS + 10);
    });
    expect(win.querySelector('.acf-log-line--focused')).toBeNull();
  });

  it('LogWindow jumpTarget 遵循 prefersReducedMotion，且同线递增 seq 可再次触发闪烁', () => {
    vi.useFakeTimers();
    setReducedMotion(true);
    const text = Array.from({ length: 600 }, (_, i) => `line-${i}`).join('\n');
    const { rerender } = render(
      <LogWindow text={text} testId="log-window" jumpTarget={null} />,
    );
    const win = screen.getByTestId('log-window');
    const scrollToSpy = vi.fn();
    win.scrollTo = scrollToSpy;

    rerender(
      <LogWindow text={text} testId="log-window" jumpTarget={{ lineIndex: 250, seq: 1 }} />,
    );
    expect(scrollToSpy).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: 'auto' }),
    );
    expect(win.querySelector('[data-log-line="250"]')?.className).toContain('acf-log-line--focused');

    act(() => {
      vi.advanceTimersByTime(LOG_FOCUS_FLASH_MS + 10);
    });
    expect(win.querySelector('[data-log-line="250"]')?.className).not.toContain(
      'acf-log-line--focused',
    );

    // 同一行递增 seq=2 仍可再次触发闪烁
    rerender(
      <LogWindow text={text} testId="log-window" jumpTarget={{ lineIndex: 250, seq: 2 }} />,
    );
    expect(win.querySelector('[data-log-line="250"]')?.className).toContain('acf-log-line--focused');
  });

  it('LogWindow 上翻态统计新追加行数，回到底部浮钮展示 +N 新行提示且回底后清零', () => {
    const makeBatch = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => `line-${from + i}`).join('\n');

    let text = makeBatch(0, 100);
    const { rerender } = render(<LogWindow text={text} testId="log-window" />);
    const el = screen.getByTestId('log-window');
    const state = anchorLogWindowLayout(el, () => text.split('\n').length);

    // 先贴底再上翻
    act(() => {
      state.scrollTop = 100 * LOG_ROW_HEIGHT - 500;
      fireEvent.scroll(el);
    });
    act(() => {
      state.scrollTop = 10 * LOG_ROW_HEIGHT;
      fireEvent.scroll(el);
    });

    // 尚未有新追加行：浮钮出现但不显示 +N 徽章
    expect(screen.getByTestId('log-window-back-to-bottom')).toBeTruthy();
    expect(screen.queryByTestId('log-window-new-lines')).toBeNull();

    // 第一批追加 7 行 → +7 新行
    text = `${text}\n${makeBatch(100, 107)}`;
    rerender(<LogWindow text={text} testId="log-window" />);
    expect(screen.getByTestId('log-window-new-lines').textContent).toBe('+7 新行');
    expect(screen.getByTestId('log-window-back-to-bottom').textContent).toContain('回到底部');

    // 第二批再追加 5 行 → 累计 +12 新行
    text = `${text}\n${makeBatch(107, 112)}`;
    rerender(<LogWindow text={text} testId="log-window" />);
    expect(screen.getByTestId('log-window-new-lines').textContent).toBe('+12 新行');

    // 点击回到底部 → 滚到底部、浮钮与计数归零消失
    fireEvent.click(screen.getByTestId('log-window-back-to-bottom'));
    expect(state.scrollTop).toBe(112 * LOG_ROW_HEIGHT - 500);
    expect(screen.queryByTestId('log-window-back-to-bottom')).toBeNull();
  });
});

describe('UX-OPT-5: 样式契约静态守卫（双主题、reduced-motion、零 transition: all）', () => {
  const css = readFileSync(
    join(__dirname, '..', 'styles', 'ux-execution-logs.css'),
    'utf-8',
  );

  it('包含亮/暗双主题令牌、900ms 聚焦高亮类与 prefers-reduced-motion 降级，且严禁 transition: all', () => {
    expect(css).toContain(':root');
    expect(css).toContain("html[data-theme='dark']");
    expect(css).toContain('.acf-log-line--focused');
    expect(css).toContain('900ms');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).not.toMatch(/transition(?:-property)?\s*:\s*[^;]*\ball\b/i);
  });
});
