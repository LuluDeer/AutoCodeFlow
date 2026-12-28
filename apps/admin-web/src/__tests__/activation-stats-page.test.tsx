/**
 * 能力用量看板单测：概览总数、按能力分布、按项目归属、空态、时间窗切换重取。
 * API 按 GET /api/capability-activation/stats 契约 mock，不触网。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import dayjs from 'dayjs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ActivationStatsPage from '../pages/ActivationStatsPage';
import { useIsMobile } from '../hooks/useIsMobile';
import {
  getActivationStats,
  getQuotaStatus,
  type ActivationStats,
} from '../api/capability-activation';

vi.mock('../api/capability-activation', () => ({
  getActivationStats: vi.fn(),
  getQuotaStatus: vi.fn(),
}));

// `useIsMobile` 显式 mock：既有桌面用例钉成 false，移动场景钉成 true，
// 不依赖 jsdom 的 matchMedia 桩恰好返回桌面值。
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: vi.fn() }));

/** 用可点击的假时间选择器替代真实控件的弹层交互，只验证 onChange → 重取链路。 */
vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  const { default: dayjs } = await import('dayjs');
  return {
    ...actual,
    DatePicker: {
      ...actual.DatePicker,
      RangePicker: ({
        onChange,
      }: {
        onChange?: (dates: [unknown, unknown] | null) => void;
      }) => (
        <div data-testid="stats-range">
          <button
            type="button"
            onClick={() => onChange?.([dayjs('2026-05-01'), dayjs('2026-05-31')])}
          >
            切换时间范围
          </button>
        </div>
      ),
    },
  };
});

const SAMPLE: ActivationStats = {
  total: 17,
  byCapability: [
    { capabilityKey: 'browser', count: 12, success: 10, failure: 1, blocked: 1 },
    { capabilityKey: 'filesystem', count: 5, success: 4, failure: 1, blocked: 0 },
  ],
  byProject: [
    { projectId: 'proj-a', count: 10 },
    { projectId: null, count: 7 },
  ],
};

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ActivationStatsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(useIsMobile).mockReturnValue(false);
  vi.mocked(getActivationStats).mockReset().mockResolvedValue(SAMPLE);
  vi.mocked(getQuotaStatus).mockReset().mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe('能力用量看板', () => {
  it('概览渲染时间窗内的累计总数', async () => {
    renderPage();
    expect(await screen.findByText('17')).toBeTruthy();
    expect(screen.getByText('累计激活次数')).toBeTruthy();
    expect(screen.getByText('统计时间范围')).toBeTruthy();
  });

  it('按能力表格渲染次数与成功/失败/拦截分布', async () => {
    renderPage();
    await screen.findByText('browser');
    expect(screen.getByText('filesystem')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.getByText('成功 10')).toBeTruthy();
    expect(screen.getByText('成功 4')).toBeTruthy();
    expect(screen.getByText('拦截 1')).toBeTruthy();
    // 表格设了 scroll.x 后 antd 会额外渲染隐藏的列宽测量 div（含同名文本），
    // 用 columnheader role 精确断言真实表头，避免被测量节点误判为重复。
    expect(screen.getByRole('columnheader', { name: '用量占比' })).toBeTruthy();
  });

  it('按项目表格渲染项目与未归属项目', async () => {
    renderPage();
    await screen.findByText('proj-a');
    expect(screen.getByText('未归属项目')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
  });

  it('空数据显示中文提示', async () => {
    vi.mocked(getActivationStats).mockResolvedValue({
      total: 0,
      byCapability: [],
      byProject: [],
    });
    renderPage();
    await screen.findByText('暂无能力激活记录，先到工作台提交一个方案');
    expect(screen.queryByText('按能力分布')).toBeNull();
  });

  it('切换时间范围后按整天边界重新请求（结束日含 23:59:59.999）', async () => {
    renderPage();
    await screen.findByText('累计激活次数');
    await waitFor(() => {
      expect(getActivationStats).toHaveBeenCalledTimes(1);
    });
    const firstCall = vi.mocked(getActivationStats).mock.calls[0];

    fireEvent.click(screen.getByRole('button', { name: '切换时间范围' }));
    await waitFor(() => {
      expect(getActivationStats).toHaveBeenCalledTimes(2);
    });
    const secondCall = vi.mocked(getActivationStats).mock.calls[1];

    for (const call of [firstCall, secondCall]) {
      expect(call).toHaveLength(2);
      expect(call[0]).toBe(new Date(call[0] ?? '').toISOString());
      expect(call[1]).toBe(new Date(call[1] ?? '').toISOString());
    }
    expect(secondCall[0]).toBe(dayjs('2026-05-01').startOf('day').toISOString());
    expect(secondCall[1]).toBe(dayjs('2026-05-31').endOf('day').toISOString());
    expect(Date.parse(secondCall[0] ?? '')).toBeLessThan(Date.parse(firstCall[0] ?? ''));
    expect(Date.parse(secondCall[1] ?? '')).toBeGreaterThan(Date.parse(secondCall[0] ?? ''));
  });

  it('历史区间不渲染「近 N 天」配额面板，也不再发配额请求', async () => {
    renderPage();
    await screen.findByText('累计激活次数');
    await waitFor(() => expect(getQuotaStatus).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '切换时间范围' }));
    await waitFor(() => expect(getActivationStats).toHaveBeenCalledTimes(2));

    expect(screen.queryByText('配额状态')).toBeNull();
    expect(getQuotaStatus).toHaveBeenCalledTimes(1);
    expect(getQuotaStatus).toHaveBeenCalledWith(30);
  });

  it('stats 请求失败：三张概览卡显示占位符而非 0，错误条可见', async () => {
    vi.mocked(getActivationStats).mockRejectedValue(new Error('stats down'));
    renderPage();

    expect(await screen.findByText('用量数据加载失败，请稍后重试。')).toBeTruthy();
    for (const testId of ['stat-total', 'stat-capabilities', 'stat-projects']) {
      expect(screen.getByTestId(testId).textContent).toContain('—');
      expect(screen.getByTestId(testId).textContent).not.toMatch(/(^|\D)0(\D|$)/);
    }
  });
});

describe('能力用量看板移动端卡片列表（MOBILE-CARD-01）', () => {
  it('≤768 渲染卡片列表而非桌面表格：能力三态与项目归属可见', async () => {
    // 反证：修复前页面没有 `isMobile` 分支——同样 mock `useIsMobile=true` 时
    // 仍渲染桌面两张 `<Table>`（「用量占比」表头在场），且页面上不存在
    // `activation-mobile-cards`。下面「卡片容器存在」「用量占比消失」在旧代码上必红。
    vi.mocked(useIsMobile).mockReturnValue(true);
    renderPage();

    const cards = await screen.findByTestId('activation-mobile-cards');
    const capabilities = within(cards).getByTestId('activation-mobile-capabilities');
    const projects = within(cards).getByTestId('activation-mobile-projects');

    const browserCard = within(capabilities).getByTestId(
      'activation-mobile-capability-browser',
    );
    expect(within(browserCard).getByText('browser')).toBeTruthy();
    expect(within(browserCard).getByText('成功 10')).toBeTruthy();
    expect(within(browserCard).getByText('失败 1')).toBeTruthy();
    expect(within(browserCard).getByText('拦截 1')).toBeTruthy();

    expect(within(projects).getByText('proj-a')).toBeTruthy();
    expect(within(projects).getByText('未归属项目')).toBeTruthy();

    expect(screen.queryByText('用量占比')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeNull();
  });
});
