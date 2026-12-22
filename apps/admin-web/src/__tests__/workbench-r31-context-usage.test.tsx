/**
 * R31 ContextUsage 三态与本地化回归。
 *
 * 验收级别：单测 / 内存替身（直接渲染 ContextUsageCard，不触网）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import { ContextUsageCard } from '../components/workbench/inspector/ContextUsage';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

function usageDetail(usage: WorkbenchSessionDetail['usage']): WorkbenchSessionDetail {
  return {
    sessionId: 's-r31-context-usage',
    kind: 'chat',
    status: 'running',
    steps: [],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
    usage,
  };
}

function sectionText(): string {
  return screen.getByTestId('workbench-context-usage').textContent ?? '';
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('R31 ContextUsage 三态', () => {
  it('meter 态：total/window 可得时保留 progressbar、百分比与本地化明细', () => {
    render(
      <ContextUsageCard
        detail={usageDetail({ total: 65, window: 100, cache: 10, input: 40, output: 10, reasoning: 5 })}
      />,
    );

    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('上下文用量');
    const bar = screen.getByRole('progressbar', { name: '上下文用量条' });
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect(bar.getAttribute('aria-valuenow')).toBe('65');
    expect(bar.className).toContain('is-warning');
    expect(screen.queryByTestId('workbench-context-usage-total')).toBeNull();
    expect(screen.queryByTestId('workbench-context-usage-missing')).toBeNull();
    expect(sectionText()).toContain('65%');
    for (const part of ['缓存 10', '输入 40', '输出 10', '推理 5']) {
      expect(sectionText()).toContain(part);
    }
  });

  it('used-only 态：total 有限但 window 缺失时只显示已用 tokens，不画进度条', () => {
    render(
      <ContextUsageCard
        detail={usageDetail({ total: 12345, window: null, cache: null, input: 12000, output: 345, reasoning: null })}
      />,
    );

    expect(screen.queryAllByRole('progressbar')).toHaveLength(0);
    expect(document.querySelector('.cxwb-context-usage-fill')).toBeNull();
    const total = screen.getByTestId('workbench-context-usage-total');
    expect(total.textContent).toBe('已用 12,345 tokens · 窗口未知');
    expect(screen.queryByTestId('workbench-context-usage-missing')).toBeNull();
    expect(sectionText()).not.toContain('%');
    expect(sectionText()).toContain('缓存 —');
    expect(sectionText()).toContain('输入 12000');
    expect(sectionText()).toContain('输出 345');
    expect(sectionText()).toContain('推理 —');
  });

  it.each([
    ['window null', { total: 65, window: null }],
    ['window undefined', { total: 65 }],
    ['window 0', { total: 65, window: 0 }],
    ['window 负数', { total: 65, window: -1 }],
    ['window NaN', { total: 65, window: Number.NaN }],
  ] as Array<[string, WorkbenchSessionDetail['usage']]>)(
    'used-only 态：%s 同样不画进度条',
    (_name, usage) => {
      render(<ContextUsageCard detail={usageDetail(usage)} />);

      expect(screen.queryAllByRole('progressbar')).toHaveLength(0);
      expect(screen.getByTestId('workbench-context-usage-total').textContent).toBe(
        '已用 65 tokens · 窗口未知',
      );
    },
  );

  it.each([
    ['usage null', null],
    ['usage undefined', undefined],
    ['usage 空对象', {}],
    ['total null', { total: null, window: 100 }],
    ['total 缺失', { window: 100 }],
    ['total NaN', { total: Number.NaN, window: 100 }],
  ] as Array<[string, WorkbenchSessionDetail['usage']]>)(
    'missing 态：%s → 用量未知 + missingTitle，不伪造 0 或百分比',
    (_name, usage) => {
      render(<ContextUsageCard detail={usageDetail(usage)} />);

      const missing = screen.getByTestId('workbench-context-usage-missing');
      expect(missing.textContent).toBe('用量未知');
      expect(missing.getAttribute('title')).toBe('会话详情未提供用量数据');
      expect(screen.queryAllByRole('progressbar')).toHaveLength(0);
      expect(document.querySelector('.cxwb-context-usage-fill')).toBeNull();
      expect(screen.queryByTestId('workbench-context-usage-total')).toBeNull();
      expect(sectionText()).not.toContain('%');
    },
  );

  it('used-only 数值格式：确定性千分位，0 也照实显示', () => {
    const cases: Array<[number, string]> = [
      [0, '已用 0 tokens · 窗口未知'],
      [999, '已用 999 tokens · 窗口未知'],
      [1000, '已用 1,000 tokens · 窗口未知'],
      [1234567, '已用 1,234,567 tokens · 窗口未知'],
    ];
    for (const [total, expected] of cases) {
      const view = render(<ContextUsageCard detail={usageDetail({ total, window: null })} />);
      expect(screen.getByTestId('workbench-context-usage-total').textContent).toBe(expected);
      view.unmount();
    }
  });

  it('meter 态：total 超过 window 时 aria-valuenow 钳制在 100，不出现越界百分比', () => {
    render(<ContextUsageCard detail={usageDetail({ total: 150, window: 100 })} />);

    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100');
    expect(sectionText()).toContain('100%');
  });
});

describe('R31 ContextUsage 本地化', () => {
  it('en locale：title、aria、明细、usedOnly、missing 全部走英文词条', async () => {
    await setLanguage('en');
    const { rerender } = render(
      <ContextUsageCard
        detail={usageDetail({ total: 65, window: 100, cache: 10, input: 40, output: 10, reasoning: 5 })}
      />,
    );

    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Context usage');
    expect(screen.getByRole('progressbar', { name: 'Context usage bar' })).toBeTruthy();
    expect(sectionText()).toContain('Cache 10');
    expect(sectionText()).toContain('Input 40');
    expect(sectionText()).toContain('Output 10');
    expect(sectionText()).toContain('Reasoning 5');

    rerender(<ContextUsageCard detail={usageDetail({ total: 12345, window: null })} />);
    expect(screen.getByTestId('workbench-context-usage-total').textContent).toBe(
      '12,345 tokens used · window unknown',
    );

    rerender(<ContextUsageCard detail={usageDetail(null)} />);
    expect(screen.getByTestId('workbench-context-usage-missing').textContent).toBe('Usage unavailable');
    expect(screen.getByTestId('workbench-context-usage-missing').getAttribute('title')).toBe(
      'Session detail does not include usage data.',
    );
  });
});
