/**
 * 值守职责加固 UI 组件单测：
 *  1) 顶部值守效能总览记分卡（巡检轮次、有效产出率、降级预警 + 一键清零、重复风险徽章）；
 *  2) 表单加固字段（单轮上限、静默 NO_REPLY、连续无发现阈值、零 Token 预检）与职责重叠预警检测。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../../i18n';
import employeeDutyZh from '../../../locales/groups/employeeDuty.zh';
import EmployeeDutyPage from '../EmployeeDutyPage';
import { employeeDutyApi } from '../api';
import type { DutyEffectivenessSummary, EmployeeDutyCharter } from '../types';

vi.mock('../api', () => ({
  employeeDutyApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    toggle: vi.fn(),
    remove: vi.fn(),
    run: vi.fn(),
    runs: vi.fn(),
    checkOverlap: vi.fn(),
    effectiveness: vi.fn(),
  },
}));

const mocked = vi.mocked(employeeDutyApi);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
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

const CHARTER_ID = 'd1111111-1111-4111-8111-111111111111';
const EMP_ID = 'e1111111-1111-4111-8111-111111111111';

const sampleCharter: EmployeeDutyCharter = {
  id: CHARTER_ID,
  name: '构建告警巡检',
  employeeId: EMP_ID,
  scopeType: 'project',
  scopeRef: 'proj-alpha',
  intervalMinutes: 30,
  triggerConditions: { keywords: ['构建失败', '超时'] },
  actionConfig: { actionType: 'create_work_item' },
  cooldownMinutes: 30,
  maxRunsPerHour: 10,
  budgetQuotaLimit: null,
  maxWorkItemsPerRound: 5,
  quietReplyEnabled: true,
  precheckConfig: { kind: 'http_health', url: 'https://status.example.com/healthz', timeoutMs: 2500 },
  consecutiveNoopRuns: 12,
  noopStepdownThreshold: 10,
  lastEffectiveness: {
    patrolRounds: 20,
    actionableCount: 4,
    noopCount: 16,
    actionableRate: 0.2,
    kpiStatus: 'stepdown_recommended',
  },
  enabled: true,
  version: 3,
  lastRunAt: '2026-12-26T02:00:00Z',
  createdBy: 1,
  updatedBy: 1,
  createdAt: '2026-12-24T01:00:00Z',
  updatedAt: '2026-12-26T02:00:00Z',
};

const sampleEffectiveness: DutyEffectivenessSummary = {
  totalCharters: 1,
  enabledCharters: 1,
  patrolRounds: 20,
  actionableCount: 4,
  noopCount: 16,
  actionableRate: 0.2,
  consecutiveNoopRuns: 12,
  stepdownRecommended: true,
  stepdownRecommendedCount: 1,
  duplicateRiskCount: 2,
  windowDays: 30,
  items: [
    {
      charterId: CHARTER_ID,
      charterName: '构建告警巡检',
      employeeId: EMP_ID,
      scopeType: 'project',
      scopeRef: 'proj-alpha',
      enabled: true,
      patrolRounds: 20,
      actionableCount: 4,
      noopCount: 16,
      actionableRate: 0.2,
      consecutiveNoopRuns: 12,
      noopStepdownThreshold: 10,
      stepdownRecommended: true,
      kpiStatus: 'stepdown_recommended',
      duplicateRiskCount: 2,
      maxWorkItemsPerRound: 5,
      quietReplyEnabled: true,
      hasPrecheck: true,
      lastRunAt: '2026-12-26T02:00:00Z',
    },
  ],
};

function renderPage() {
  return render(
    <MemoryRouter>
      <EmployeeDutyPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', employeeDutyZh, true, true);
  act(() => {
    void i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('EmployeeDutyPage Hardening & Telemetry UI', () => {
  it('展示效能总览记分卡、降级预警条与重复风险徽章，并支持一键清零无发现计数', async () => {
    mocked.list.mockResolvedValue({ items: [sampleCharter], total: 1, page: 1, pageSize: 100 });
    mocked.effectiveness.mockResolvedValue(sampleEffectiveness);
    mocked.update.mockResolvedValue({ ...sampleCharter, consecutiveNoopRuns: 0, version: 4 });

    renderPage();

    expect(await screen.findByTestId('duty-effectiveness-scorecard')).toBeTruthy();
    expect(await screen.findByText('20.0%')).toBeTruthy();
    expect(await screen.findByTestId('duty-stepdown-alerts')).toBeTruthy();
    expect(screen.getByTestId('duty-dup-risk-badge').textContent).toContain('2 组重叠风险');

    fireEvent.click(screen.getByRole('button', { name: '清零无发现计数' }));
    await waitFor(() => {
      expect(mocked.update).toHaveBeenCalledWith(CHARTER_ID, {
        expectedVersion: 3,
        resetNoopCounter: true,
      });
    });
  });

  it('新建弹窗点击「检测职责重叠」展示按 score 排序的重合关键词预警', async () => {
    mocked.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    mocked.effectiveness.mockResolvedValue({
      ...sampleEffectiveness,
      totalCharters: 0,
      enabledCharters: 0,
      stepdownRecommended: false,
      stepdownRecommendedCount: 0,
      duplicateRiskCount: 0,
      items: [],
    });
    mocked.checkOverlap.mockResolvedValue({
      hasOverlap: true,
      threshold: 0.35,
      candidates: [
        {
          charterId: CHARTER_ID,
          charterName: '构建告警巡检',
          employeeId: EMP_ID,
          scopeType: 'project',
          scopeRef: 'proj-alpha',
          enabled: true,
          score: 0.78,
          tokenJaccard: 0.71,
          bigramJaccard: 0.65,
          scopeOverlap: true,
          matchedKeywords: ['构建失败', '超时'],
          reasons: ['同项目范围与触发关键词高度重合'],
        },
      ],
    });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '新建职责' }));

    await screen.findByLabelText('职责名称');
    fireEvent.change(screen.getByLabelText('职责名称'), { target: { value: 'CI 构建失败巡检' } });
    fireEvent.change(screen.getByLabelText('范围引用'), { target: { value: 'proj-alpha' } });
    fireEvent.change(screen.getByLabelText('触发关键词（逗号分隔）'), {
      target: { value: '构建失败, 超时' },
    });

    fireEvent.click(screen.getByTestId('duty-charter-check-overlap'));

    await waitFor(() => {
      expect(mocked.checkOverlap).toHaveBeenCalledWith(
        expect.objectContaining({
          scopeType: 'project',
          scopeRef: 'proj-alpha',
          name: 'CI 构建失败巡检',
          triggerConditions: { keywords: ['构建失败', '超时'] },
        }),
      );
    });
    expect(await screen.findByTestId('duty-overlap-warning')).toBeTruthy();
    expect(screen.getByText(/相似度 78%/)).toBeTruthy();
    expect(screen.getByText('构建失败')).toBeTruthy();
  });
});
