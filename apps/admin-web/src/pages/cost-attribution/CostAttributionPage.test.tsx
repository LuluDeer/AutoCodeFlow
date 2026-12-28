// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { getBudgetForecast, type BudgetForecastOverview } from '../../api/budgetForecast';
import { getCostAttribution } from '../../api/costAttribution';
import type { CostAttributionResult } from './types';
import type { DailyUsagePoint, UsageActivityHeatmapProps } from './UsageActivityHeatmap';
import CostAttributionPage from './CostAttributionPage';

const heatmapPropsSpy = vi.fn<(props: UsageActivityHeatmapProps) => void>();

vi.mock('../../api/costAttribution', () => ({
  getCostAttribution: vi.fn(),
  exportCostAttributionCsv: vi.fn(),
}));

vi.mock('../../api/budgetForecast', () => ({
  getBudgetForecast: vi.fn(),
}));

vi.mock('./UsageActivityHeatmap', () => ({
  default: (props: UsageActivityHeatmapProps) => {
    heatmapPropsSpy(props);
    return (
      <div
        data-testid="mock-usage-activity-heatmap"
        data-default-metric={props.defaultMetric ?? ''}
        data-end-date={typeof props.endDate === 'string' ? props.endDate : ''}
        data-points-count={String(props.dailyPoints.length)}
      >
        {JSON.stringify(props.dailyPoints)}
      </div>
    );
  },
}));

vi.mock('./CostAttributionTable', () => ({
  default: ({ items }: { items: Array<{ label: string }> }) => (
    <div data-testid="mock-cost-attribution-table">
      {items.map((item) => item.label).join(',')}
    </div>
  ),
}));

vi.mock('./CostAttributionSnapshotsPanel', () => ({
  default: () => null,
}));

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SAMPLE_ATTRIBUTION: CostAttributionResult = {
  page: 1,
  pageSize: 20,
  total: 1,
  summary: {
    totalCostMicroUsd: '95000000',
    totalAgentStepCostMicroUsd: '35000000',
    reconciliationDeltaMicroUsd: '25000000',
    totalCalls: 420,
    unpricedCalls: 0,
    unpricedCoverage: 0,
    amountIsLowerBound: false,
  },
  items: [
    {
      key: 'proj-alpha',
      label: 'Project Alpha (Not A Model)',
      calls: 420,
      promptTokens: 120000,
      completionTokens: 45000,
      costMicroUsd: '95000000',
      pricedCalls: 420,
      agentStepCostMicroUsd: '35000000',
      reconciliationDeltaMicroUsd: '25000000',
      unpricedCalls: 0,
    },
  ],
};

function makeForecastResponse(
  dailySeries: BudgetForecastOverview['dailySeries'],
): BudgetForecastOverview {
  return {
    generatedAt: '2026-04-01T08:00:00.000Z',
    scope: 'global',
    days: 84,
    summary: {
      totalPools: 1,
      overPaceCount: 0,
      atRiskCount: 0,
      watchCount: 0,
      okCount: 1,
      spikeCount: 0,
      avgDailyBurnMicroUsd: '2500000',
    },
    pools: [],
    dailySeries,
    forecastPoints: [],
  };
}

describe('CostAttributionPage — Wave 58 P1-2 UsageActivityHeatmap wiring', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (!window.matchMedia) {
      window.matchMedia = ((q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    }
  });

  beforeEach(async () => {
    await setLanguage('en');
    heatmapPropsSpy.mockReset();
    vi.mocked(getCostAttribution).mockReset().mockResolvedValue(SAMPLE_ATTRIBUTION);
    vi.mocked(getBudgetForecast).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('loads real per-day points from forecast dailySeries (84d), sets defaultMetric="costUsd", and never labels project/team names as topModel', async () => {
    vi.mocked(getBudgetForecast).mockResolvedValue(
      makeForecastResponse([
        {
          date: '2026-03-30',
          actualMicroUsd: '1500000',
          actualUsd: 1.5,
          projectedMicroUsd: null,
          projectedUsd: null,
          isForecast: false,
        },
        {
          date: '2026-03-31',
          actualMicroUsd: '3250000',
          actualUsd: 3.25,
          projectedMicroUsd: null,
          projectedUsd: null,
          isForecast: false,
        },
        {
          date: '2026-04-01',
          actualMicroUsd: '0',
          actualUsd: 0,
          projectedMicroUsd: '2375000',
          projectedUsd: 2.375,
          isForecast: true,
        },
      ]),
    );

    render(<CostAttributionPage />);

    await waitFor(() => {
      expect(getBudgetForecast).toHaveBeenCalledWith(
        { scope: 'global', days: 84 },
        expect.any(AbortSignal),
      );
    });

    const heatmap = await screen.findByTestId('mock-usage-activity-heatmap');
    await waitFor(() => {
      expect(heatmap.getAttribute('data-points-count')).toBe('2');
    });

    expect(heatmap.getAttribute('data-default-metric')).toBe('costUsd');
    const points = JSON.parse(heatmap.textContent || '[]') as DailyUsagePoint[];
    expect(points).toEqual([
      { date: '2026-03-30', sessions: 0, tokens: 0, costUsd: 1.5, topModel: null },
      { date: '2026-03-31', sessions: 0, tokens: 0, costUsd: 3.25, topModel: null },
    ]);
    // Never leaks project/team/employee label as topModel and never fabricates $95 single-day spike
    expect(heatmap.textContent).not.toContain('Project Alpha');
    expect(points.every((pt) => pt.topModel === null)).toBe(true);
  });

  it('gracefully degrades heatmap dailyPoints to [] when forecast fails without fabricating from summary', async () => {
    vi.mocked(getBudgetForecast).mockRejectedValue(new Error('forecast unavailable'));

    render(<CostAttributionPage />);

    await waitFor(() => {
      expect(screen.getByTestId('mock-cost-attribution-table').textContent).toContain(
        'Project Alpha (Not A Model)',
      );
    });

    const heatmap = await screen.findByTestId('mock-usage-activity-heatmap');
    await waitFor(() => {
      expect(getBudgetForecast).toHaveBeenCalledTimes(1);
    });
    expect(heatmap.getAttribute('data-points-count')).toBe('0');
    expect(heatmap.textContent).toBe('[]');
  });

  it('drops stale out-of-order forecast responses via useRaceGuard', async () => {
    const first = makeDeferred<BudgetForecastOverview>();
    const second = makeDeferred<BudgetForecastOverview>();
    vi.mocked(getBudgetForecast)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    render(<CostAttributionPage />);

    await waitFor(() => {
      expect(getBudgetForecast).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('mock-cost-attribution-table').textContent).toContain(
        'Project Alpha',
      );
    });

    // Wait for Refresh button to exit loading state before triggering second forecast request
    const refreshBtn = screen.getByRole('button', { name: /refresh/i });
    await waitFor(() => {
      expect(refreshBtn.className).not.toContain('ant-btn-loading');
    });
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(getBudgetForecast).toHaveBeenCalledTimes(2);
    });

    // Second (newer) request resolves first
    await act(async () => {
      second.resolve(
        makeForecastResponse([
          {
            date: '2026-04-01',
            actualMicroUsd: '7000000',
            actualUsd: 7,
            projectedMicroUsd: null,
            projectedUsd: null,
            isForecast: false,
          },
        ]),
      );
      await Promise.resolve();
    });

    const heatmap = await screen.findByTestId('mock-usage-activity-heatmap');
    await waitFor(() => {
      expect(heatmap.textContent).toContain('"costUsd":7');
    });

    // First (stale) request resolves late — must NOT overwrite newer data
    await act(async () => {
      first.resolve(
        makeForecastResponse([
          {
            date: '2026-03-01',
            actualMicroUsd: '999000000',
            actualUsd: 999,
            projectedMicroUsd: null,
            projectedUsd: null,
            isForecast: false,
          },
        ]),
      );
      await Promise.resolve();
    });

    expect(heatmap.textContent).toContain('"costUsd":7');
    expect(heatmap.textContent).not.toContain('999');
  });
});
