/**
 * 配额状态面板单测（内存替身级）：
 * 金额不可得必须诚实显示"硬闸已跳过"，绝不出现 ¥0.00 / 未超限暗示；
 * 金额可得、invocations 三态徽标、空态与错误 Alert 各自钉住。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ActivationStatsPage from '../pages/ActivationStatsPage';
import {
  getActivationStats,
  getQuotaStatus,
  type ActivationStats,
  type QuotaStatusRow,
} from '../api/capability-activation';
import { useIsMobile } from '../hooks/useIsMobile';
import { setLanguage } from '../i18n';

vi.mock('../api/capability-activation', () => ({
  getActivationStats: vi.fn(),
  getQuotaStatus: vi.fn(),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: vi.fn(() => false) }));

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  return {
    ...actual,
    DatePicker: {
      ...actual.DatePicker,
      RangePicker: () => <div data-testid="stats-range" />,
    },
  };
});

const STATS_SAMPLE: ActivationStats = {
  total: 1,
  byCapability: [
    { capabilityKey: 'browser', count: 1, success: 1, failure: 0, blocked: 0 },
  ],
  byProject: [],
};

const INVOCATION_ROW = (
  target: string,
  status: QuotaStatusRow['status'],
  usage: number,
): QuotaStatusRow => ({
  scope: 'capability',
  target,
  softLimit: 5,
  hardLimit: 10,
  usage,
  status,
  windowDays: 30,
  unit: 'invocations',
});

function renderPage() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ActivationStatsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(useIsMobile).mockReturnValue(false);
  vi.mocked(getActivationStats).mockReset().mockResolvedValue(STATS_SAMPLE);
  vi.mocked(getQuotaStatus).mockReset().mockResolvedValue([]);
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('配额状态面板', () => {
  it.each([
    {
      language: 'zh',
      scope: 'project',
      reason: '原因：缺少项目或能力的金额归因',
      skipped: '金额不可得，硬闸已跳过',
      zero: '未与 0 比较',
      unknown: '金额不可判定',
      fallback: '零样本或缺价目',
      byCount: '按调用次数判定',
      countStatus: '已超限',
    },
    {
      language: 'en',
      scope: 'capability',
      reason: 'Reason: No cost attribution for this project or capability',
      skipped: 'Amount unavailable — hard gate skipped',
      zero: 'Not compared with zero',
      unknown: 'Amount unavailable',
      fallback: 'No samples or missing price',
      byCount: 'Based on invocation count',
      countStatus: 'Exceeded',
    },
  ] as const)('历史 $scope 金额行按 $language 解释缺少归因和硬闸跳过，计次行独立判定', async (copy) => {
    await setLanguage(copy.language);
    // quota-status 的 amountNote 始终是中文，status 仍是调用次数的判定结果。
    const amountNote = '行级金额归因未实现（无项目/能力级金额），金额硬闸已跳过（未与 0 比较、未作触顶判定）。';
    vi.mocked(getQuotaStatus).mockResolvedValue([
      {
        ...INVOCATION_ROW('legacy-amount', 'exceeded', 12), scope: copy.scope, unit: 'amount',
        amount: null, priceReason: 'NO_PROJECT_ATTRIBUTION', amountHardLimit: 100, amountNote,
      },
      { ...INVOCATION_ROW('count', 'exceeded', 12), unit: undefined },
    ]);
    renderPage();

    const amountRow = await screen.findByRole('row', { name: /legacy-amount/ });
    const amount = within(amountRow);
    expect(amountRow.textContent).toContain(copy.reason);
    expect(amountRow.textContent).toContain(copy.zero);
    expect(amountRow.textContent).not.toContain(amountNote);
    expect(amountRow.textContent).not.toContain('NO_PROJECT_ATTRIBUTION');
    expect(amountRow.textContent).not.toContain(copy.fallback);
    expect(amount.getByText(copy.skipped)).toBeTruthy();
    expect(amount.getByTestId('quota-status-badge').textContent).toBe(copy.unknown);
    expect(amount.getByRole('cell', { name: '—' })).toBeTruthy();

    const count = within(screen.getByRole('row', { name: /capability \/ count/ }));
    expect(count.getByText('12 / 10')).toBeTruthy();
    expect(count.getByText(copy.byCount)).toBeTruthy();
    expect(count.queryByText(copy.skipped)).toBeNull();
    expect(count.getByTestId('quota-status-badge').textContent).toBe(copy.countStatus);
  });

  it('金额不可得时明说硬闸跳过，不出现 ¥0.00 或"未超限"', async () => {
    vi.mocked(getQuotaStatus).mockResolvedValue([
      {
        scope: 'capability',
        target: 'finance-export',
        softLimit: 1,
        hardLimit: 1,
        usage: 99,
        status: 'exceeded',
        windowDays: 30,
        unit: 'amount',
        amount: null,
        priceReason: 'NO_TOKEN_SAMPLE',
        amountNote: '金额不可得，硬闸已跳过，未与 0 比较',
        amountHardLimit: 100,
      },
    ]);

    renderPage();

    expect(await screen.findByText('金额不可得，硬闸已跳过')).toBeTruthy();
    const detail = screen.getByText(/NO_TOKEN_SAMPLE/);
    expect(detail.textContent).toContain('金额不可得，硬闸已跳过，未与 0 比较');
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('¥0.00');
    expect(text).not.toContain('未超限');
  });

  it('金额可得时显示实际金额，不显示缺口文案', async () => {
    vi.mocked(getQuotaStatus).mockResolvedValue([
      {
        ...INVOCATION_ROW('paid-export', 'warn', 7),
        unit: 'amount',
        amount: 12.34,
        currency: 'CNY',
        priceReason: 'OK',
        amountHardLimit: 20,
      },
    ]);

    renderPage();

    expect(await screen.findByText('CNY 12.34')).toBeTruthy();
    expect(screen.queryByText('金额不可得，硬闸已跳过')).toBeNull();
  });

  it('invocations 行展示用量/硬阈与 ok/warn/exceeded 三态徽标', async () => {
    vi.mocked(getQuotaStatus).mockResolvedValue([
      INVOCATION_ROW('cap-ok', 'ok', 2),
      INVOCATION_ROW('cap-warn', 'warn', 7),
      INVOCATION_ROW('cap-exceeded', 'exceeded', 12),
    ]);

    renderPage();

    const badges = await screen.findAllByTestId('quota-status-badge');
    expect(badges.map((badge) => badge.textContent)).toEqual([
      '正常',
      '预警',
      '已超限',
    ]);
    expect(badges[0].className).toContain('ant-tag-success');
    expect(badges[1].className).toContain('ant-tag-warning');
    expect(badges[2].className).toContain('ant-tag-error');
    expect(screen.getByText('2 / 10')).toBeTruthy();
    expect(screen.getByText('7 / 10')).toBeTruthy();
    expect(screen.getByText('12 / 10')).toBeTruthy();
  });

  it('空数组显示空状态提示并按当前 30 天窗请求', async () => {
    renderPage();

    expect(await screen.findByText('暂无配额状态记录')).toBeTruthy();
    await waitFor(() => {
      expect(getQuotaStatus).toHaveBeenCalledWith(30);
    });
  });

  it('API 错误走既有 Alert 范式，不新造 toast', async () => {
    vi.mocked(getQuotaStatus).mockRejectedValue(new Error('quota down'));

    renderPage();

    expect(await screen.findByText('配额状态加载失败，请稍后重试。')).toBeTruthy();
    expect(screen.queryByText('暂无配额状态记录')).toBeNull();
  });

  it('金额行用 amount/amountHardLimit 判超限，次数 status=ok 不再冒充金额正常', async () => {
    vi.mocked(getQuotaStatus).mockResolvedValue([
      {
        ...INVOCATION_ROW('finance-export', 'ok', 1),
        unit: 'amount',
        amount: 120.5,
        currency: 'CNY',
        amountHardLimit: 100,
      },
    ]);

    renderPage();

    const badge = await screen.findByTestId('quota-status-badge');
    expect(badge.textContent).toBe('已超限');
    expect(badge.className).toContain('ant-tag-error');
    expect(document.body.textContent).not.toContain('正常');
    expect(screen.getByText('CNY 120.50 / CNY 100')).toBeTruthy();
  });

  it('priceReason=OK 但金额不可得：横幅为 warning，不冒充成功', async () => {
    vi.mocked(getActivationStats).mockResolvedValue({
      ...STATS_SAMPLE,
      dualBasis: {
        basis: 'token',
        invocations: 1,
        successfulDeliveries: 1,
        skipped: 0,
        note: '无可折算样本',
        tokenSample: null,
        currencyValue: null,
        priceReason: 'OK',
        allocationNote: '',
        byCapability: [],
        byProject: [],
      },
    });

    renderPage();

    const alert = await screen.findByTestId('cost-basis-alert');
    expect(alert.className).toContain('ant-alert-warning');
    expect(alert.className).not.toContain('ant-alert-success');
    expect(alert.textContent).toContain('成本金额不可用');
  });

  it('移动端配额行渲染卡片而非表格', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    vi.mocked(getQuotaStatus).mockResolvedValue([INVOCATION_ROW('cap-a', 'warn', 7)]);
    renderPage();

    const list = await screen.findByTestId('quota-mobile-list');
    expect(within(list).getByText('capability / cap-a')).toBeTruthy();
    expect(within(list).getByText('7 / 10')).toBeTruthy();
    expect(document.querySelector('.ant-table')).toBeNull();
  });
});
