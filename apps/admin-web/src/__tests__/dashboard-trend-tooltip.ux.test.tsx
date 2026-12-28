/**
 * T3（P2）图表质感 UX 回归：TrendChart 的 Tooltip 双主题 + 单位。
 *
 * 旧实现 `<RechartTooltip />` 用 recharts 默认白底黑字，暗色面像一块贴纸；
 * 且悬浮数字无单位（成功率/次数分不清）。本用例锚定生产组件实际传入的
 * `contentStyle` 与 `formatter`，而不是只测常量（防止「令牌改了但没接线」）。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { cloneElement, type ReactElement, type ReactNode } from 'react';
import TrendChart from '../components/dashboard/TrendChart';
import { CHART_COLORS, DARK_TOKENS, LIGHT_TOKENS } from '../theme/tokens';

type TooltipFormatter = (value: number, name: string, item: { dataKey: string }) => [string, string];
let lastStyle: Record<string, string> | undefined;
let lastFormatter: TooltipFormatter | undefined;
let lastContent: ReactElement | undefined;

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AreaChart: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Area: (props: { dataKey?: string; stackId?: string }) => (
    <div data-testid="trend-area" data-key={props.dataKey} data-stack={props.stackId ?? ''} />
  ),
  Line: () => <div data-testid="trend-line" />,
  XAxis: () => null,
  YAxis: (props: { orientation?: string }) => (
    <div data-testid={props.orientation === 'right' ? 'trend-yaxis-right' : 'trend-yaxis-count'} />
  ),
  CartesianGrid: () => null,
  Legend: () => null,
  Tooltip: (props: { contentStyle: Record<string, string>; formatter: TooltipFormatter; content?: ReactElement }) => {
    lastStyle = props.contentStyle;
    lastFormatter = props.formatter;
    lastContent = props.content;
    return <div data-testid="chart-tooltip" />;
  },
}));

const point = { date: '01-01', success: 3, failed: 1, rate: 75 };

describe('T3 P2：趋势图 Tooltip 双主题 + 单位', () => {
  it('tooltip 工厂三色全部来自主题面令牌，文字色与 axisText 同源', () => {
    expect(CHART_COLORS.tooltip(true)).toEqual({
      backgroundColor: DARK_TOKENS.container,
      borderColor: DARK_TOKENS.border,
      color: DARK_TOKENS.textSecondary,
    });
    expect(CHART_COLORS.tooltip(false)).toEqual({
      backgroundColor: LIGHT_TOKENS.container,
      borderColor: LIGHT_TOKENS.border,
      color: LIGHT_TOKENS.textSecondary,
    });
    expect(CHART_COLORS.tooltip(true).color).toBe(CHART_COLORS.axisText(true));
    expect(CHART_COLORS.tooltip(false).color).toBe(CHART_COLORS.axisText(false));
  });

  it('暗色面渲染：Tooltip 收到暗色样式，rate 拼 %、计数拼单位词条', () => {
    render(<TrendChart trendData={[point]} isDark t={(key: string) => key} />);

    expect(screen.getByTestId('chart-tooltip')).toBeTruthy();
    expect(lastStyle).toEqual(CHART_COLORS.tooltip(true));
    expect(lastStyle?.backgroundColor).toBe(DARK_TOKENS.container);
    expect(lastFormatter?.(75, 'Success rate', { dataKey: 'rate' })).toEqual(['75%', 'Success rate']);
    expect(lastFormatter?.(3, 'Success', { dataKey: 'success' })).toEqual([
      '3 dashboard.trend.tooltip.countUnit', 'Success',
    ]);
  });

  it('亮色面渲染：Tooltip 收到亮色样式（不是暗色残留）', () => {
    render(<TrendChart trendData={[point]} isDark={false} t={(key: string) => key} />);

    expect(lastStyle).toEqual(CHART_COLORS.tooltip(false));
    expect(lastStyle?.backgroundColor).toBe(LIGHT_TOKENS.container);
  });

  it('S2 单轴契约：只有一个次数 Y 轴、无右侧成功率轴、无 rate 折线', () => {
    render(<TrendChart trendData={[point]} isDark t={(key: string) => key} />);

    expect(screen.getByTestId('trend-yaxis-count')).toBeTruthy();
    expect(screen.queryByTestId('trend-yaxis-right')).toBeNull();
    expect(screen.queryByTestId('trend-line')).toBeNull();
  });

  it('S2 堆叠契约：success/failed 都用次数，且同一 stackId 让失败脱离 0 基线', () => {
    render(<TrendChart trendData={[point]} isDark t={(key: string) => key} />);

    const areas = screen.getAllByTestId('trend-area');
    expect(areas.map(el => el.getAttribute('data-key'))).toEqual(['success', 'failed']);
    expect(areas.every(el => el.getAttribute('data-stack') === 'runs')).toBe(true);
  });

  it('S2 tooltip 契约：hover 补一行成功率文字，不新增 rate 系列', () => {
    render(<TrendChart trendData={[point]} isDark t={(key: string) => key} />);

    expect(lastContent).toBeTruthy();
    const tooltipContent = lastContent as ReactElement<{
      active?: boolean;
      label?: string | number;
      payload?: Array<Record<string, unknown>>;
    }>;
    render(cloneElement(tooltipContent, {
      active: true,
      label: '01-01',
      payload: [
        { dataKey: 'success', name: 'Success', value: 3, color: '#22c55e', payload: point },
        { dataKey: 'failed', name: 'Failed', value: 1, color: '#ef4444', payload: point },
      ],
    }));
    expect(screen.getByTestId('trend-tip-rate').textContent).toContain('75%');
  });

  it('整窗补零时显示无样本，但只有失败的真实日期仍正常绘制', () => {
    const emptyDay = { ...point, success: 0, failed: 0, rate: null };
    const { rerender } = render(<TrendChart trendData={[emptyDay]} isDark t={key => key} />);
    expect(screen.getByText('console.dash.trendEmpty')).toBeTruthy();
    expect(screen.queryByTestId('trend-area')).toBeNull();
    rerender(<TrendChart trendData={[{ ...point, success: 0, rate: 0 }]} isDark t={key => key} />);
    expect(screen.getAllByTestId('trend-area')).toHaveLength(2);
  });

  it('readFailed：显示「数据暂不可用」占位，不画 area/line（不伪造零平线）', () => {
    render(<TrendChart trendData={[point]} isDark t={(key: string) => key} readFailed />);

    expect(screen.getByTestId('dashboard-trend-unavailable').textContent).toBe('dashboard.trend.unavailable');
    expect(screen.queryByTestId('trend-area')).toBeNull();
    expect(screen.queryByTestId('trend-line')).toBeNull();
  });
});
