// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { client } from '../api/client';
import * as employeeRoiApi from '../api/employeeRoi';
import { setLanguage } from '../i18n';
import EmployeeRoiScorecardPanel, {
  type EmployeeRoiScorecardResponse,
} from '../pages/employees/EmployeeRoiScorecardPanel';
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

vi.mock('../api/employeeRoi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/employeeRoi')>();
  return {
    ...actual,
    getEmployeeRoiScorecard: vi.fn(),
  };
});

const mockedApi = vi.mocked(employeeRoiApi, true);

const SAMPLE_RESPONSE_30D: EmployeeRoiScorecardResponse = {
  generatedAt: '2026-12-26T19:30:00.000Z',
  windowDays: 30,
  summary: {
    totalEstimatedHoursSaved: 186.5,
    totalDeliverables: 142,
    totalAiCostMicroUsd: '124850000',
    activeEmployees: 4,
    totalRuns: 412,
    avgSuccessRatePct: 84.3,
  },
  degradedSections: [],
  employees: [
    {
      employeeId: 'emp-tuning-1',
      employeeName: '变更审查助手',
      title: '发布合规检查',
      grade: 'L1',
      roiTier: 'needs_tuning',
      roiScore: 48,
      totalRuns: 64,
      succeededRuns: 40,
      failedRuns: 24,
      approvalCount: 27,
      successRatePct: 62.5,
      approvalInterventionRatePct: 42.2,
      estimatedHoursSaved: 14.0,
      deliverablesCount: 11,
      aiCostMicroUsd: '38400000',
      tuningAdviceZh: '审批介入率高达 42.2%，建议将只读仓库巡检工具设为自动放行。',
      tuningAdviceEn:
        'Approval intervention is 42.2% — allow-list read-only repository inspection tools.',
      detailRoute: '/employees/emp-tuning-1',
    },
    {
      employeeId: 'emp-s-1',
      employeeName: '值班排障专家',
      title: 'SRE 值守数字员工',
      grade: 'L2',
      roiTier: 'S',
      roiScore: 95,
      totalRuns: 156,
      succeededRuns: 150,
      failedRuns: 6,
      approvalCount: 10,
      successRatePct: 96.2,
      approvalInterventionRatePct: 6.4,
      estimatedHoursSaved: 84.5,
      deliverablesCount: 62,
      aiCostMicroUsd: '32150000',
      tuningAdviceZh: '表现卓越，建议固化当前版本为组织参考模板。',
      tuningAdviceEn: 'Top-tier efficiency — consider promoting this version as a template.',
      detailRoute: '/employees/emp-s-1',
    },
    {
      employeeId: 'emp-b-1',
      employeeName: '文档周报专员',
      title: '研发周报汇总',
      grade: 'L1',
      roiTier: 'B',
      roiScore: 68,
      totalRuns: 78,
      succeededRuns: 64,
      failedRuns: 14,
      approvalCount: 18,
      successRatePct: 82.1,
      approvalInterventionRatePct: 23.1,
      estimatedHoursSaved: 32.0,
      deliverablesCount: 27,
      aiCostMicroUsd: '21300000',
      detailRoute: '/employees/emp-b-1',
    },
    {
      employeeId: 'emp-a-1',
      employeeName: '工单分诊专员',
      title: '客户工单自动定级',
      grade: 'L1',
      roiTier: 'A',
      roiScore: 84,
      totalRuns: 114,
      succeededRuns: 105,
      failedRuns: 9,
      approvalCount: 14,
      successRatePct: 92.1,
      approvalInterventionRatePct: 12.3,
      estimatedHoursSaved: 56.0,
      deliverablesCount: 42,
      aiCostMicroUsd: '33000000',
      detailRoute: '/employees/emp-a-1',
    },
  ],
};

const SAMPLE_RESPONSE_7D: EmployeeRoiScorecardResponse = {
  generatedAt: '2026-12-26T19:35:00.000Z',
  windowDays: 7,
  summary: {
    totalEstimatedHoursSaved: 42.0,
    totalDeliverables: 31,
    totalAiCostMicroUsd: '29500000',
    activeEmployees: 2,
    totalRuns: 88,
    avgSuccessRatePct: 94.0,
  },
  degradedSections: [],
  employees: [
    SAMPLE_RESPONSE_30D.employees![1],
    SAMPLE_RESPONSE_30D.employees![3],
  ],
};

const SAMPLE_EMPTY_RESPONSE: EmployeeRoiScorecardResponse = {
  generatedAt: '2026-12-26T19:40:00.000Z',
  windowDays: 30,
  summary: {
    totalEstimatedHoursSaved: 0,
    totalDeliverables: 0,
    totalAiCostMicroUsd: '0',
    activeEmployees: 0,
    totalRuns: 0,
  },
  degradedSections: [],
  employees: [],
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="current-route">{`${loc.pathname}${loc.search}`}</div>;
}

function renderPanel(options?: {
  dark?: boolean;
  initialDays?: 7 | 30 | 90;
  onSelectEmployee?: (employeeId: string) => void;
}) {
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
      <MemoryRouter initialEntries={['/employees']}>
        <LocationProbe />
        <Routes>
          <Route
            path="/employees"
            element={
              <EmployeeRoiScorecardPanel
                initialDays={options?.initialDays}
                onSelectEmployee={options?.onSelectEmployee}
              />
            }
          />
          <Route
            path="/employees/:id"
            element={<div data-testid="employee-detail-page">Employee Detail</div>}
          />
          <Route
            path="*"
            element={<div data-testid="other-route">Other</div>}
          />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe('EmployeeRoiScorecardPanel (INNOV-21)', () => {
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

  it('API 客户端按约定路径 GET /employees/analytics/roi-scorecard 传参', async () => {
    const getSpy = vi
      .spyOn(client, 'get')
      .mockResolvedValueOnce(SAMPLE_RESPONSE_30D)
      .mockResolvedValueOnce(SAMPLE_RESPONSE_7D);

    const actualModule = await vi.importActual<typeof import('../api/employeeRoi')>(
      '../api/employeeRoi',
    );
    const controller = new AbortController();

    const defaultRes = await actualModule.getEmployeeRoiScorecard();
    expect(defaultRes.windowDays).toBe(30);
    expect(getSpy).toHaveBeenNthCalledWith(
      1,
      '/employees/analytics/roi-scorecard',
      { params: { days: 30 } },
    );

    const scopedRes = await actualModule.employeeRoiApi.getScorecard(
      { days: 7 },
      controller.signal,
    );
    expect(scopedRes.windowDays).toBe(7);
    expect(getSpy).toHaveBeenNthCalledWith(
      2,
      '/employees/analytics/roi-scorecard',
      {
        params: { days: 7 },
        signal: controller.signal,
      },
    );

    getSpy.mockRestore();
  });

  it('展示加载骨架并在响应后渲染 3 张 AnimatedNumber KPI 卡与按评级排序的员工 ROI 榜单', async () => {
    let resolveReq!: (v: EmployeeRoiScorecardResponse) => void;
    mockedApi.getEmployeeRoiScorecard.mockImplementationOnce(
      () =>
        new Promise<EmployeeRoiScorecardResponse>((res) => {
          resolveReq = res;
        }),
    );

    renderPanel();

    expect(screen.getByTestId('roi-loading-skeleton')).toBeTruthy();

    await act(async () => {
      resolveReq(SAMPLE_RESPONSE_30D);
    });

    await waitFor(() => {
      expect(screen.queryByTestId('roi-loading-skeleton')).toBeNull();
    });

    // 顶部 3 张 AnimatedNumber KPI 卡
    expect(screen.getByTestId('roi-kpi-hours-saved').textContent).toBe('186.5 h');
    expect(screen.getByTestId('roi-kpi-deliverables').textContent).toBe('142');
    expect(screen.getByTestId('roi-kpi-ai-cost').textContent).toBe('$124.85');

    // 榜单按 S → A → B → Needs Tuning 排序
    const list = screen.getByTestId('roi-leaderboard-list');
    const cards = within(list).getAllByTestId(/^roi-employee-card-/);
    expect(cards.map((el) => el.getAttribute('data-testid'))).toEqual([
      'roi-employee-card-emp-s-1',
      'roi-employee-card-emp-a-1',
      'roi-employee-card-emp-b-1',
      'roi-employee-card-emp-tuning-1',
    ]);

    // S / A / B / Needs Tuning 徽章
    expect(screen.getByTestId('roi-tier-badge-emp-s-1').textContent).toContain('S');
    expect(screen.getByTestId('roi-tier-badge-emp-a-1').textContent).toContain('A');
    expect(screen.getByTestId('roi-tier-badge-emp-b-1').textContent).toContain('B');
    expect(
      screen.getByTestId('roi-tier-badge-emp-tuning-1').textContent,
    ).toContain('Needs Tuning');

    // 成功率与审批介入率双进度条
    expect(
      screen.getByTestId('roi-success-progress-emp-s-1').textContent,
    ).toContain('96.2%');
    expect(
      screen.getByTestId('roi-approval-progress-emp-s-1').textContent,
    ).toContain('6.4%');
    expect(
      screen.getByTestId('roi-success-progress-emp-tuning-1').textContent,
    ).toContain('62.5%');
    expect(
      screen.getByTestId('roi-approval-progress-emp-tuning-1').textContent,
    ).toContain('42.2%');

    // 调优建议展示
    expect(
      screen.getByTestId('roi-tuning-advice-emp-tuning-1').textContent,
    ).toContain('审批介入率高达 42.2%');
  });

  it('支持顶部 7 天 / 30 天 / 90 天窗口切换并重新请求数据', async () => {
    mockedApi.getEmployeeRoiScorecard
      .mockResolvedValueOnce(SAMPLE_RESPONSE_30D)
      .mockResolvedValueOnce(SAMPLE_RESPONSE_7D);

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('roi-kpi-hours-saved').textContent).toBe('186.5 h');
    });

    fireEvent.click(screen.getByText('7 天'));

    await waitFor(() => {
      expect(mockedApi.getEmployeeRoiScorecard).toHaveBeenCalledWith(
        { days: 7 },
        expect.any(AbortSignal),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('roi-kpi-hours-saved').textContent).toBe('42.0 h');
      expect(screen.getByTestId('roi-kpi-deliverables').textContent).toBe('31');
      expect(screen.getByTestId('roi-kpi-ai-cost').textContent).toBe('$29.50');
    });
  });

  it('支持按 S/A/B/Needs Tuning 评级过滤，空筛选可一键重置回全部', async () => {
    mockedApi.getEmployeeRoiScorecard.mockResolvedValueOnce({
      ...SAMPLE_RESPONSE_30D,
      employees: [
        SAMPLE_RESPONSE_30D.employees![1], // S
        SAMPLE_RESPONSE_30D.employees![0], // needs_tuning
      ],
    });

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('roi-employee-card-emp-s-1')).toBeTruthy();
    });

    // 切到 Needs Tuning
    const tuningPill = screen.getByTestId('roi-filter-needs_tuning');
    fireEvent.click(tuningPill);
    expect(tuningPill.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('roi-employee-card-emp-tuning-1')).toBeTruthy();
    expect(screen.queryByTestId('roi-employee-card-emp-s-1')).toBeNull();

    // 切到 B（0 条 → 展示筛选空态并可一键重置）
    fireEvent.click(screen.getByTestId('roi-filter-B'));
    expect(screen.getByTestId('roi-filter-empty')).toBeTruthy();

    fireEvent.click(screen.getByTestId('roi-filter-reset'));
    expect(screen.getByTestId('roi-employee-card-emp-s-1')).toBeTruthy();
    expect(screen.getByTestId('roi-employee-card-emp-tuning-1')).toBeTruthy();
  });

  it('点击查看详情跳转到员工详情页，非法路由安全回退到 /employees/:id', async () => {
    mockedApi.getEmployeeRoiScorecard.mockResolvedValueOnce({
      ...SAMPLE_RESPONSE_30D,
      employees: [
        {
          ...SAMPLE_RESPONSE_30D.employees![0],
          detailRoute: 'javascript:alert(1)',
        },
      ],
    });

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('roi-detail-btn-emp-tuning-1')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('roi-detail-btn-emp-tuning-1'));

    await waitFor(() => {
      expect(screen.getByTestId('current-route').textContent).toBe(
        '/employees/emp-tuning-1',
      );
    });
  });

  it('传入 onSelectEmployee 回调时优先触发回调而非路由跳转', async () => {
    const onSelect = vi.fn();
    mockedApi.getEmployeeRoiScorecard.mockResolvedValueOnce(SAMPLE_RESPONSE_7D);

    renderPanel({ onSelectEmployee: onSelect });

    await waitFor(() => {
      expect(screen.getByTestId('roi-detail-btn-emp-s-1')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('roi-detail-btn-emp-s-1'));
    expect(onSelect).toHaveBeenCalledWith('emp-s-1');
    expect(screen.getByTestId('current-route').textContent).toBe('/employees');
  });

  it('空数据态优雅展示并支持一键扩展至 90 天窗口', async () => {
    mockedApi.getEmployeeRoiScorecard
      .mockResolvedValueOnce(SAMPLE_EMPTY_RESPONSE)
      .mockResolvedValueOnce({ ...SAMPLE_EMPTY_RESPONSE, windowDays: 90 });

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('roi-empty-state')).toBeTruthy();
    });
    expect(screen.getByTestId('roi-kpi-hours-saved').textContent).toBe('0.0 h');

    fireEvent.click(screen.getByTestId('roi-empty-expand-window'));

    await waitFor(() => {
      expect(mockedApi.getEmployeeRoiScorecard).toHaveBeenCalledWith(
        { days: 90 },
        expect.any(AbortSignal),
      );
    });
  });

  it('兼容平铺顶层 KPI、items 数组、0–1 比例字段与自动调优建议兜底', async () => {
    mockedApi.getEmployeeRoiScorecard.mockResolvedValueOnce({
      days: 30,
      items: [
        {
          employeeId: 'emp-compat-1',
          employeeName: '兼容契约测试员工',
          grade: 'L2',
          totalSessions: 50,
          successRate: 0.6,
          approvalRate: 0.44,
          savedHours: 12.5,
          artifactsCount: 9,
          aiCostUsd: 35.0,
        },
      ],
      degradedSections: ['cost_attribution'],
    });

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('roi-employee-card-emp-compat-1')).toBeTruthy();
    });

    // 从行聚合出总 KPI
    expect(screen.getByTestId('roi-kpi-hours-saved').textContent).toBe('12.5 h');
    expect(screen.getByTestId('roi-kpi-deliverables').textContent).toBe('9');
    expect(screen.getByTestId('roi-kpi-ai-cost').textContent).toBe('$35.00');

    // 0–1 比例归一化为百分比；低成功率+高审批自动归类为 Needs Tuning 且生成调优建议
    expect(
      screen.getByTestId('roi-success-progress-emp-compat-1').textContent,
    ).toContain('60.0%');
    expect(
      screen.getByTestId('roi-approval-progress-emp-compat-1').textContent,
    ).toContain('44.0%');
    expect(
      screen.getByTestId('roi-tier-badge-emp-compat-1').textContent,
    ).toContain('Needs Tuning');
    expect(
      screen.getByTestId('roi-tuning-advice-emp-compat-1').textContent,
    ).toContain('执行成功率偏低');

    // 部分降级提示可见且不阻塞主卡片
    expect(screen.getByTestId('roi-degraded-alert')).toBeTruthy();
  });

  it('接口异常时展示错误态，点击重试后恢复正常数据', async () => {
    mockedApi.getEmployeeRoiScorecard
      .mockRejectedValueOnce(new Error('Analytics query timeout'))
      .mockResolvedValueOnce(SAMPLE_RESPONSE_30D);

    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('roi-error-state')).toBeTruthy();
    });
    expect(screen.getByTestId('roi-error-state').textContent).toContain(
      'Analytics query timeout',
    );

    fireEvent.click(screen.getByTestId('roi-error-retry'));

    await waitFor(() => {
      expect(screen.queryByTestId('roi-error-state')).toBeNull();
      expect(screen.getByTestId('roi-kpi-hours-saved').textContent).toBe('186.5 h');
    });
  });

  it('支持英文语言切换与暗色主题渲染', async () => {
    await act(async () => {
      await setLanguage('en');
    });
    mockedApi.getEmployeeRoiScorecard.mockResolvedValueOnce(SAMPLE_RESPONSE_30D);

    renderPanel({ dark: true });

    await waitFor(() => {
      expect(screen.getByText('Digital Employee ROI Scorecard')).toBeTruthy();
      // 标题是静态文案、首帧即在；KPI 卡片要等 getEmployeeRoiScorecard 的异步结果落地才渲染。
      // 只等标题会在慢机器/覆盖率插桩下断言到加载态（run 52823371080 shard 4）——等数据节点。
      expect(screen.getByTestId('roi-kpi-hours-saved')).toBeTruthy();
    });

    expect(screen.getByText('Est. Hours Saved')).toBeTruthy();
    expect(screen.getByText('Total Deliverables')).toBeTruthy();
    expect(screen.getByText('Total AI Cost (USD)')).toBeTruthy();
    expect(
      screen.getByTestId('roi-tier-badge-emp-s-1').textContent,
    ).toContain('S · Elite');
    expect(
      screen.getByTestId('roi-tier-badge-emp-tuning-1').textContent,
    ).toBe('Needs Tuning');
    expect(
      screen.getByTestId('roi-success-progress-emp-s-1').textContent,
    ).toContain('Success Rate');
    expect(
      screen.getByTestId('roi-approval-progress-emp-s-1').textContent,
    ).toContain('Approval Intervention');
    expect(
      screen.getByTestId('roi-tuning-advice-emp-tuning-1').textContent,
    ).toContain('allow-list read-only repository inspection tools');
    expect(
      screen.getByTestId('roi-detail-btn-emp-s-1').textContent,
    ).toContain('View Details');
  });

  it('源码守卫：零 transition: all、零未注册 t() 调用、零裸调 toLocaleString 且 API 文件仅 export type 重导出', () => {
    const panelSrc = readFileSync(
      resolve(__dirname, '../pages/employees/EmployeeRoiScorecardPanel.tsx'),
      'utf-8',
    );
    const apiSrc = readFileSync(
      resolve(__dirname, '../api/employeeRoi.ts'),
      'utf-8',
    );

    expect(panelSrc).not.toMatch(/transition\s*:\s*['"]?\s*all\b/i);
    expect(panelSrc).not.toMatch(/\bt\(\s*['"]/);
    expect(panelSrc).not.toMatch(/toLocale(String|DateString)\(/);

    // 遵循 check-web-type-drift：src/api/employeeRoi.ts 禁止顶格手写 interface/type 声明
    expect(apiSrc).not.toMatch(/^(export\s+)?(interface|type)\s+\w+/m);
  });
});
