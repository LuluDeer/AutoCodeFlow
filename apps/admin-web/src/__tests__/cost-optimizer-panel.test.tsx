// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { client } from '../api/client';
import * as costOptimizerApi from '../api/costOptimizer';
import { setLanguage } from '../i18n';
import CostOptimizerPanel, {
  type CostOptimizerRecommendationsResponse,
} from '../pages/cost-attribution/CostOptimizerPanel';
import { useThemeStore } from '../theme/store';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }
});

vi.mock('../api/costOptimizer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/costOptimizer')>();
  return {
    ...actual,
    getCostOptimizerRecommendations: vi.fn(),
  };
});

const mockedApi = vi.mocked(costOptimizerApi, true);

const SAMPLE_RESPONSE_30D: CostOptimizerRecommendationsResponse = {
  generatedAt: '2026-12-26T19:30:00.000Z',
  windowDays: 30,
  analyzedCalls: 14280,
  totalSpendMicroUsd: 248_500_000,
  estimatedMonthlySavingsMicroUsd: 62_400_000,
  savingsPct: 25.1,
  degradedSections: [],
  recommendations: [
    {
      id: 'prompt_cache_opportunity:anthropic-claude-sonnet-4',
      category: 'prompt_cache_opportunity',
      impact: 'medium',
      targetLabel: 'anthropic/claude-sonnet-4',
      targetKey: 'gw_prod_docs',
      currentSpendMicroUsd: 64_000_000,
      estimatedMonthlySavingsMicroUsd: 18_400_000,
      titleZh: '为 anthropic/claude-sonnet-4 的大上下文请求开启 Prompt Cache',
      titleEn: 'Enable Prompt Caching for large-context requests on anthropic/claude-sonnet-4',
      detailZh: '近 30 天产生 5,120 次大输入请求，当前缓存命中率仅 8%（低于 15%）。固化系统提示词前缀预计月省 $18.40。',
      detailEn: 'Over the last 30 days, 5,120 large-prompt calls had only 8% cache hit rate (< 15%). Stabilizing system prefixes saves ~$18.40/month.',
      actionRoute: '/settings?tab=ai',
      metrics: {
        largePromptCalls: 5120,
        cacheHitPct: 8,
        targetCacheHitPct: 45,
        cacheDiscountPct: 90,
        windowDays: 30,
      },
    },
    {
      id: 'model_right_sizing:openai-gpt-4o',
      category: 'model_right_sizing',
      impact: 'high',
      targetLabel: 'openai/gpt-4o',
      targetKey: 'gw_prod_billing',
      currentSpendMicroUsd: 120_000_000,
      estimatedMonthlySavingsMicroUsd: 36_000_000,
      titleZh: '将 openai/gpt-4o 的高频短输出流量降级至 gpt-4o-mini',
      titleEn: 'Right-size short-output traffic from openai/gpt-4o to gpt-4o-mini',
      detailZh: '近 30 天 6,400 次成功调用中 80% 属于低复杂短输出请求。通过网关路由降级至 gpt-4o-mini，单次降本约 65%，预计月省 $36.00。',
      detailEn: '80% of 6,400 successful calls over the last 30 days were short outputs. Routing them to gpt-4o-mini cuts unit cost by ~65%, saving ~$36.00/month.',
      actionRoute: '/llm-gateway/policies',
      metrics: {
        okCalls: 6400,
        eligibleCalls: 5120,
        shortOutputPct: 80,
        avgCompletionTokens: 140,
        recommendedModel: 'gpt-4o-mini',
        unitSavingsPct: 65,
        windowDays: 30,
      },
    },
    {
      id: 'retry_waste:openai-gpt-4o-batch',
      category: 'retry_waste',
      impact: 'low',
      targetLabel: 'openai/gpt-4o-batch',
      targetKey: 'gw_batch_sync',
      currentSpendMicroUsd: 40_000_000,
      estimatedMonthlySavingsMicroUsd: 8_000_000,
      titleZh: '治理 openai/gpt-4o-batch 的高频重试与回退损耗（异常占比 14.5%）',
      titleEn: 'Eliminate retry and fallback waste on openai/gpt-4o-batch (14.5% affected)',
      detailZh: '近 30 天共 840 次调用发生 120 次额外重试，建议配置指数退避与备用上游通道。',
      detailEn: 'Recorded 120 extra retry attempts across 840 calls in 30 days. Configure exponential backoff and a fallback upstream route.',
      actionRoute: '/settings/ai-providers',
      metrics: {
        totalCalls: 840,
        failedCalls: 95,
        failureRatePct: 11.3,
        extraAttempts: 120,
        problematicRatePct: 14.5,
        windowDays: 30,
      },
    },
  ],
};

const SAMPLE_RESPONSE_7D: CostOptimizerRecommendationsResponse = {
  generatedAt: '2026-12-26T19:35:00.000Z',
  windowDays: 7,
  analyzedCalls: 3120,
  totalSpendMicroUsd: 58_200_000,
  estimatedMonthlySavingsMicroUsd: 41_000_000,
  savingsPct: 16.4,
  degradedSections: [],
  recommendations: [SAMPLE_RESPONSE_30D.recommendations[1]],
};

const SAMPLE_HEALTHY_RESPONSE: CostOptimizerRecommendationsResponse = {
  generatedAt: '2026-12-26T19:40:00.000Z',
  windowDays: 30,
  analyzedCalls: 9450,
  totalSpendMicroUsd: 42_000_000,
  estimatedMonthlySavingsMicroUsd: 0,
  savingsPct: 0,
  degradedSections: [],
  recommendations: [],
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="current-route">{`${loc.pathname}${loc.search}`}</div>;
}

function renderPanel(options?: { dark?: boolean; initialDays?: 7 | 30 | 90 }) {
  const isDark = options?.dark === true;
  useThemeStore.getState().setMode(isDark ? 'dark' : 'light');
  return render(
    <ConfigProvider
      theme={{
        algorithm: isDark
          ? antdTheme.darkAlgorithm
          : antdTheme.defaultAlgorithm,
      }}
    >
      <MemoryRouter initialEntries={['/cost-attribution']}>
        <LocationProbe />
        <Routes>
          <Route
            path="/cost-attribution"
            element={<CostOptimizerPanel initialDays={options?.initialDays} />}
          />
          <Route
            path="*"
            element={<div data-testid="target-destination">Destination</div>}
          />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe('CostOptimizerPanel (INNOV-8)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await act(async () => {
      await setLanguage('zh');
    });
    useThemeStore.getState().setMode('light');
  });

  afterEach(() => {
    cleanup();
  });

  it('API 客户端按约定路径 GET /cost-attribution/optimizer/recommendations 传参', async () => {
    const getSpy = vi
      .spyOn(client, 'get')
      .mockResolvedValueOnce(SAMPLE_RESPONSE_30D)
      .mockResolvedValueOnce(SAMPLE_RESPONSE_7D);

    const actualModule = await vi.importActual<typeof import('../api/costOptimizer')>(
      '../api/costOptimizer',
    );
    const controller = new AbortController();

    const defaultRes = await actualModule.getCostOptimizerRecommendations();
    expect(defaultRes.windowDays).toBe(30);
    expect(getSpy).toHaveBeenNthCalledWith(
      1,
      '/cost-attribution/optimizer/recommendations',
      { params: { days: 30 } },
    );

    const sevenRes = await actualModule.getCostOptimizerRecommendations(
      { days: 7 },
      controller.signal,
    );
    expect(sevenRes.windowDays).toBe(7);
    expect(getSpy).toHaveBeenNthCalledWith(
      2,
      '/cost-attribution/optimizer/recommendations',
      { params: { days: 7 }, signal: controller.signal },
    );

    getSpy.mockRestore();
  });

  it('展示加载骨架并在响应后渲染 3 张 AnimatedNumber KPI 卡与按影响度排序的省钱建议卡', async () => {
    let resolveReq!: (v: CostOptimizerRecommendationsResponse) => void;
    mockedApi.getCostOptimizerRecommendations.mockImplementationOnce(
      () =>
        new Promise<CostOptimizerRecommendationsResponse>((res) => {
          resolveReq = res;
        }),
    );

    renderPanel();

    expect(screen.getByTestId('optimizer-loading-skeleton')).toBeTruthy();

    await act(async () => {
      resolveReq(SAMPLE_RESPONSE_30D);
    });

    await waitFor(() => {
      expect(screen.queryByTestId('optimizer-loading-skeleton')).toBeNull();
    });

    // 3 张 AnimatedNumber KPI 卡
    expect(screen.getByTestId('optimizer-kpi-total-spend').textContent).toBe('$248.50');
    expect(screen.getByTestId('optimizer-kpi-monthly-savings').textContent).toBe('$62.40');
    expect(screen.getByTestId('optimizer-kpi-savings-pct').textContent).toContain('25.1%');
    expect(screen.getByTestId('optimizer-kpi-analyzed-calls').textContent).toBe('14,280');

    // 建议卡按影响等级降序排列（high → medium → low）
    const list = screen.getByTestId('optimizer-recommendations-list');
    const cards = within(list).getAllByTestId(/^optimizer-rec-card-/);
    expect(cards.map((el) => el.getAttribute('data-testid'))).toEqual([
      'optimizer-rec-card-model_right_sizing:openai-gpt-4o',
      'optimizer-rec-card-prompt_cache_opportunity:anthropic-claude-sonnet-4',
      'optimizer-rec-card-retry_waste:openai-gpt-4o-batch',
    ]);

    // 卡片核心要素：影响等级徽标、目标模型/Key、预计月省绿标、行动建议与指标
    const rightSizeId = 'model_right_sizing:openai-gpt-4o';
    expect(
      screen.getByTestId(`optimizer-impact-badge-${rightSizeId}`).textContent,
    ).toContain('高影响');
    expect(
      screen.getByTestId(`optimizer-target-badge-${rightSizeId}`).textContent,
    ).toContain('openai/gpt-4o → gpt-4o-mini');
    expect(
      screen.getByTestId(`optimizer-target-key-${rightSizeId}`).textContent,
    ).toContain('gw_prod_billing');
    expect(
      screen.getByTestId(`optimizer-savings-badge-${rightSizeId}`).textContent,
    ).toContain('$36.00');
    expect(
      screen.getByText(/通过网关路由降级至 gpt-4o-mini/),
    ).toBeTruthy();
  });

  it('支持顶部 7 天 / 30 天 / 90 天窗口切换并重新请求数据', async () => {
    mockedApi.getCostOptimizerRecommendations
      .mockResolvedValueOnce(SAMPLE_RESPONSE_30D)
      .mockResolvedValueOnce(SAMPLE_RESPONSE_7D);

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('optimizer-kpi-total-spend').textContent).toBe('$248.50');
    });

    fireEvent.click(screen.getByText('7 天'));

    await waitFor(() => {
      expect(mockedApi.getCostOptimizerRecommendations).toHaveBeenCalledWith(
        { days: 7 },
        expect.any(AbortSignal),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('optimizer-kpi-total-spend').textContent).toBe('$58.20');
      expect(screen.getByTestId('optimizer-kpi-monthly-savings').textContent).toBe('$41.00');
      expect(screen.getByTestId('optimizer-kpi-analyzed-calls').textContent).toBe('3,120');
    });
  });

  it('支持按类别过滤胶囊切换并在某类别为空时支持一键重置回全部', async () => {
    mockedApi.getCostOptimizerRecommendations.mockResolvedValueOnce({
      ...SAMPLE_RESPONSE_30D,
      recommendations: SAMPLE_RESPONSE_30D.recommendations.slice(0, 2),
    });

    renderPanel();

    await waitFor(() => {
      expect(
        screen.getByTestId('optimizer-rec-card-model_right_sizing:openai-gpt-4o'),
      ).toBeTruthy();
    });

    // 切到 Prompt Cache 机会
    const cachePill = screen.getByTestId('optimizer-filter-prompt_cache_opportunity');
    fireEvent.click(cachePill);
    expect(cachePill.getAttribute('aria-pressed')).toBe('true');
    expect(
      screen.getByTestId(
        'optimizer-rec-card-prompt_cache_opportunity:anthropic-claude-sonnet-4',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByTestId('optimizer-rec-card-model_right_sizing:openai-gpt-4o'),
    ).toBeNull();

    // 切到 Retry Waste（0 条 → 展示筛选空态并可一键回全部）
    fireEvent.click(screen.getByTestId('optimizer-filter-retry_waste'));
    expect(screen.getByTestId('optimizer-filter-empty')).toBeTruthy();

    fireEvent.click(screen.getByTestId('optimizer-filter-reset'));
    expect(
      screen.getByTestId('optimizer-rec-card-model_right_sizing:openai-gpt-4o'),
    ).toBeTruthy();
    expect(
      screen.getByTestId(
        'optimizer-rec-card-prompt_cache_opportunity:anthropic-claude-sonnet-4',
      ),
    ).toBeTruthy();
  });

  it('点击「一键前往配置」直达 rec.actionRoute，且不安全路由禁用按钮', async () => {
    mockedApi.getCostOptimizerRecommendations.mockResolvedValueOnce({
      ...SAMPLE_RESPONSE_30D,
      recommendations: [
        SAMPLE_RESPONSE_30D.recommendations[0],
        {
          ...SAMPLE_RESPONSE_30D.recommendations[2],
          id: 'rec-unsafe',
          actionRoute: 'javascript:alert(1)',
        },
      ],
    });

    renderPanel();

    const cacheRecId = 'prompt_cache_opportunity:anthropic-claude-sonnet-4';
    await waitFor(() => {
      expect(screen.getByTestId(`optimizer-configure-btn-${cacheRecId}`)).toBeTruthy();
    });

    const unsafeBtn = screen.getByTestId(
      'optimizer-configure-btn-rec-unsafe',
    ) as HTMLButtonElement;
    expect(unsafeBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId(`optimizer-configure-btn-${cacheRecId}`));

    await waitFor(() => {
      expect(screen.getByTestId('current-route').textContent).toBe('/settings?tab=ai');
    });
  });

  it('零浪费健康态优雅展示并支持一键切换到 90 天窗口复查', async () => {
    mockedApi.getCostOptimizerRecommendations
      .mockResolvedValueOnce(SAMPLE_HEALTHY_RESPONSE)
      .mockResolvedValueOnce({ ...SAMPLE_HEALTHY_RESPONSE, windowDays: 90 });

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('optimizer-healthy-state')).toBeTruthy();
    });

    expect(screen.getByText(/成本结构健康，暂未发现明显浪费/)).toBeTruthy();
    expect(screen.getByTestId('optimizer-kpi-monthly-savings').textContent).toBe('$0.00');

    fireEvent.click(screen.getByTestId('optimizer-healthy-expand-window'));

    await waitFor(() => {
      expect(mockedApi.getCostOptimizerRecommendations).toHaveBeenCalledWith(
        { days: 90 },
        expect.any(AbortSignal),
      );
    });
  });

  it('部分数据源分片降级时渲染温和提示且仍展示其余有效建议', async () => {
    mockedApi.getCostOptimizerRecommendations.mockResolvedValueOnce({
      ...SAMPLE_RESPONSE_7D,
      degradedSections: ['llm_gateway_call_logs', 'model_prices'],
    });

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('optimizer-degraded-alert')).toBeTruthy();
    });
    const alertText = screen.getByTestId('optimizer-degraded-alert').textContent ?? '';
    expect(alertText).toContain('LLM 网关调用日志');
    expect(alertText).toContain('模型价目表');
    expect(
      screen.getByTestId('optimizer-rec-card-model_right_sizing:openai-gpt-4o'),
    ).toBeTruthy();
  });

  it('接口异常时展示错误卡片，点击重试后恢复正常数据', async () => {
    mockedApi.getCostOptimizerRecommendations
      .mockRejectedValueOnce(new Error('Upstream timeout'))
      .mockResolvedValueOnce(SAMPLE_RESPONSE_30D);

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('optimizer-error-state')).toBeTruthy();
    });
    expect(screen.getByTestId('optimizer-error-state').textContent).toContain(
      'Upstream timeout',
    );

    fireEvent.click(screen.getByTestId('optimizer-error-retry'));

    await waitFor(() => {
      expect(screen.queryByTestId('optimizer-error-state')).toBeNull();
      expect(screen.getByTestId('optimizer-kpi-total-spend').textContent).toBe('$248.50');
    });
  });

  it('支持英文语言切换与暗色主题渲染', async () => {
    await act(async () => {
      await setLanguage('en');
    });
    mockedApi.getCostOptimizerRecommendations.mockResolvedValueOnce(
      SAMPLE_RESPONSE_30D,
    );

    renderPanel({ dark: true });

    await waitFor(() => {
      expect(screen.getByText('AI Cost Optimization Advisor')).toBeTruthy();
    });

    expect(await screen.findByText('Period Total Spend (USD)')).toBeTruthy();
    expect(screen.getByText('Est. Monthly Savings (USD)')).toBeTruthy();
    expect(screen.getByText('Analyzed Calls')).toBeTruthy();
    expect(screen.getByTestId('optimizer-filter-model_right_sizing').textContent).toContain(
      'Model Right-Sizing',
    );
    expect(
      screen.getByTestId('optimizer-filter-prompt_cache_opportunity').textContent,
    ).toContain('Prompt Cache');
    expect(screen.getByTestId('optimizer-filter-retry_waste').textContent).toContain(
      'Retry Waste',
    );

    const rightSizeId = 'model_right_sizing:openai-gpt-4o';
    expect(
      screen.getByTestId(`optimizer-savings-badge-${rightSizeId}`).textContent,
    ).toContain('Est. save $36.00/mo');
    expect(
      screen.getByTestId(`optimizer-configure-btn-${rightSizeId}`).textContent,
    ).toContain('Configure');
  });

  it('源码守卫：CostOptimizerPanel 零 transition: all 与零未注册 t() 调用', () => {
    const panelSrc = readFileSync(
      resolve(__dirname, '../pages/cost-attribution/CostOptimizerPanel.tsx'),
      'utf-8',
    );
    expect(panelSrc).not.toMatch(/transition\s*:\s*['"]?\s*all\b/i);
    expect(panelSrc).not.toMatch(/\bt\(\s*['"]/);
  });
});
