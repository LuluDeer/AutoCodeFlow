// @vitest-environment jsdom
/**
 * INNOV-20 定时任务抖动雷达单元测试（单测 / HTTP mock 级）。
 *
 * 覆盖：
 *  1. API 契约：GET /tasks/reliability/flakiness 的默认参数（days=14, limit=20）、自定义参数、AbortSignal 透传与缓存键；
 *  2. 7d / 14d / 30d 窗口切换与刷新重试；
 *  3. 顶部 4 项核心 KPI 卡、截断提示条、抖动任务排行表、抖动分进度条（aria-valuenow）与根因诊断标签；
 *  4. 执行器偏斜告警徽标、健康对照节点展示、搜索过滤与「仅看执行器偏斜」开关；
 *  5. 推荐重试 / 退避 / 超时配置卡片（行切换联动、当前->推荐差异、结构化建议清单、执行器分布、
 *     一键复制 PATCH JSON 诚实反馈、任务详情跳转回调）；
 *  6. 错误态重试、健康无抖动态、零样本空态、中英双语切换与暗色主题零 AntD 弃用告警。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { setLanguage } from '../i18n';
import { client } from '../api/client';
import {
  DEFAULT_TASK_FLAKINESS_DAYS,
  DEFAULT_TASK_FLAKINESS_LIMIT,
  getTaskFlakinessReport,
  taskReliabilityApi,
  taskReliabilityKeys,
  type TaskFlakinessReport,
  type TaskReliabilityItem,
} from '../api/taskReliability';
import { TaskFlakinessDrawer } from '../components/tasks/TaskFlakinessDrawer';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
  },
}));

vi.mock('../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

// jsdom 缺失 antd 依赖的 ResizeObserver / matchMedia / getComputedStyle 补丁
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

const mockGet = vi.mocked(client.get);
const mockCopyText = vi.mocked(copyText);

function makeFlakyItemSkewed(
  overrides: Partial<TaskReliabilityItem> = {},
): TaskReliabilityItem {
  return {
    taskId: 'task-billing-sync-01',
    taskName: 'billing-ledger-sync',
    taskStatus: 'active',
    triggerType: 'cron',
    flakinessScore: 84,
    grade: 'critical',
    totalRuns: 20,
    successCount: 11,
    failedCount: 9,
    timeoutCount: 4,
    failureRate: 0.45,
    timeoutRate: 0.2,
    flipCount: 10,
    transitionCount: 19,
    flipRate: 0.526,
    retryUsedRuns: 7,
    retryUsageRate: 0.35,
    avgDurationMs: 42000,
    p95DurationMs: 112000,
    maxDurationMs: 148000,
    lastOutcome: 'timeout',
    lastExecutionAt: '2026-12-26T18:30:00.000Z',
    diagnosisCodes: ['high_state_flip', 'executor_skew', 'high_timeout_rate'],
    currentConfig: {
      timeout: 60,
      maxRetry: 0,
      retryDelay: 5,
      timeoutAction: 'kill',
      pinnedExecutorId: null,
    },
    executorSkew: {
      detected: true,
      severity: 'high',
      suspectExecutor: {
        executorKey: 'exec-node-bad-03',
        executorId: 'exec-node-bad-03',
        executorAddress: 'http://10.0.1.33:4001',
        executorName: 'worker-hz-03',
        totalRuns: 10,
        successCount: 2,
        failedCount: 8,
        timeoutCount: 3,
        failureRate: 0.8,
        timeoutRate: 0.3,
        avgDurationMs: 58000,
      },
      healthyExecutor: {
        executorKey: 'exec-node-good-01',
        executorId: 'exec-node-good-01',
        executorAddress: 'http://10.0.1.11:4001',
        executorName: 'worker-hz-01',
        totalRuns: 10,
        successCount: 9,
        failedCount: 1,
        timeoutCount: 1,
        failureRate: 0.1,
        timeoutRate: 0.1,
        avgDurationMs: 26000,
      },
      failureRateDelta: 0.7,
      summaryZh: '执行器 worker-hz-03 失败率达 80%，显著高于健康节点 worker-hz-01（10%）。',
      summaryEn: 'Executor worker-hz-03 failed 80% of runs vs healthy peer worker-hz-01 (10%).',
    },
    executorBreakdown: [
      {
        executorKey: 'exec-node-bad-03',
        executorId: 'exec-node-bad-03',
        executorAddress: 'http://10.0.1.33:4001',
        executorName: 'worker-hz-03',
        totalRuns: 10,
        successCount: 2,
        failedCount: 8,
        timeoutCount: 3,
        failureRate: 0.8,
        timeoutRate: 0.3,
        avgDurationMs: 58000,
      },
      {
        executorKey: 'exec-node-good-01',
        executorId: 'exec-node-good-01',
        executorAddress: 'http://10.0.1.11:4001',
        executorName: 'worker-hz-01',
        totalRuns: 10,
        successCount: 9,
        failedCount: 1,
        timeoutCount: 1,
        failureRate: 0.1,
        timeoutRate: 0.1,
        avgDurationMs: 26000,
      },
    ],
    suggestions: [
      {
        type: 'executor_pinning',
        priority: 'high',
        titleZh: '隔离异常执行器 worker-hz-03 并临时固定至健康节点',
        titleEn: 'Isolate suspect executor worker-hz-03 and pin healthy node',
        rationaleZh: 'worker-hz-03 失败率比 worker-hz-01 高出 70 个百分点。',
        rationaleEn: 'worker-hz-03 failed 70pp more often than healthy peer worker-hz-01.',
        currentValues: {},
        recommendedValues: { executorId: 'exec-node-good-01' },
      },
      {
        type: 'retry_policy',
        priority: 'high',
        titleZh: '提升最大重试次数以吸收瞬态抖动',
        titleEn: 'Increase maxRetry to absorb transient flips',
        rationaleZh: '状态翻转率达 52.6%，当前未开启重试，建议增至 3 次。',
        rationaleEn: '52.6% state flip rate with 0 retries configured; bump maxRetry to 3.',
        currentValues: { maxRetry: 0 },
        recommendedValues: { maxRetry: 3 },
      },
      {
        type: 'retry_backoff',
        priority: 'medium',
        titleZh: '拉长重试初始退避间隔',
        titleEn: 'Extend retry backoff interval',
        rationaleZh: '将退避间隔从 5s 提升至 30s，配合指数退避 ±20% 抖动缓解下游拥塞。',
        rationaleEn: 'Raise base retryDelay from 5s to 30s with exponential ±20% jitter.',
        currentValues: { retryDelay: 5 },
        recommendedValues: { retryDelay: 30 },
      },
      {
        type: 'timeout',
        priority: 'high',
        titleZh: '放宽超时上限并启用超时强杀重试',
        titleEn: 'Raise timeout ceiling and enable kill_retry',
        rationaleZh: 'P95 耗时 112s 已超过当前 60s 上限，建议调整至 180s 并切换 kill_retry。',
        rationaleEn: 'P95 duration (112s) exceeds current 60s timeout; set 180s with kill_retry.',
        currentValues: { timeout: 60, timeoutAction: 'kill' },
        recommendedValues: { timeout: 180, timeoutAction: 'kill_retry' },
      },
    ],
    ...overrides,
  };
}

function makeFlakyItemBalanced(
  overrides: Partial<TaskReliabilityItem> = {},
): TaskReliabilityItem {
  return {
    taskId: 'task-report-digest-02',
    taskName: 'nightly-digest-export',
    taskStatus: 'active',
    triggerType: 'fixed_rate',
    flakinessScore: 52,
    grade: 'flaky',
    totalRuns: 16,
    successCount: 12,
    failedCount: 4,
    timeoutCount: 0,
    failureRate: 0.25,
    timeoutRate: 0,
    flipCount: 6,
    transitionCount: 15,
    flipRate: 0.4,
    retryUsedRuns: 4,
    retryUsageRate: 0.25,
    avgDurationMs: 18500,
    p95DurationMs: 31000,
    maxDurationMs: 39000,
    lastOutcome: 'success',
    lastExecutionAt: '2026-12-26T18:10:00.000Z',
    diagnosisCodes: ['high_state_flip', 'retry_strain'],
    currentConfig: {
      timeout: 120,
      maxRetry: 1,
      retryDelay: 10,
      timeoutAction: 'kill',
      pinnedExecutorId: null,
    },
    executorSkew: null,
    executorBreakdown: [
      {
        executorKey: 'exec-node-good-01',
        executorId: 'exec-node-good-01',
        executorAddress: 'http://10.0.1.11:4001',
        executorName: 'worker-hz-01',
        totalRuns: 16,
        successCount: 12,
        failedCount: 4,
        timeoutCount: 0,
        failureRate: 0.25,
        timeoutRate: 0,
        avgDurationMs: 18500,
      },
    ],
    suggestions: [
      {
        type: 'retry_policy',
        priority: 'medium',
        titleZh: '适当提高重试预算至 2 次',
        titleEn: 'Raise maxRetry budget to 2',
        rationaleZh: '间歇性翻转 40%，增加 1 次重试可显著降低告警噪音。',
        rationaleEn: '40% flip rate; bumping maxRetry to 2 absorbs transient hiccups.',
        currentValues: { maxRetry: 1 },
        recommendedValues: { maxRetry: 2 },
      },
      {
        type: 'retry_backoff',
        priority: 'low',
        titleZh: '调整重试退避至 20s',
        titleEn: 'Tune retryDelay to 20s',
        rationaleZh: '避免短间隔连续重试碰撞限流窗口。',
        rationaleEn: 'Avoid colliding with upstream rate-limit windows.',
        currentValues: { retryDelay: 10 },
        recommendedValues: { retryDelay: 20 },
      },
    ],
    ...overrides,
  };
}

function makeReport(overrides: Partial<TaskFlakinessReport> = {}): TaskFlakinessReport {
  const items = overrides.items ?? [makeFlakyItemSkewed(), makeFlakyItemBalanced()];
  return {
    generatedAt: '2026-12-26T19:00:00.000Z',
    windowDays: 14,
    limit: 20,
    summary: {
      analyzedTaskCount: 42,
      returnedTaskCount: items.length,
      totalExecutionsAnalyzed: 860,
      flakyTaskCount: items.filter((i) => i.flakinessScore >= 40).length,
      criticalTaskCount: items.filter((i) => i.flakinessScore >= 70).length,
      executorSkewTaskCount: items.filter((i) => i.executorSkew?.detected).length,
      highTimeoutTaskCount: items.filter((i) => i.timeoutRate >= 0.15 && i.timeoutCount >= 2).length,
      avgFlakinessScore: 68,
      truncated: false,
    },
    items,
    ...overrides,
  };
}

describe('taskReliability API & TaskFlakinessDrawer (INNOV-20)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await setLanguage('zh');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('calls GET /tasks/reliability/flakiness with default days=14, limit=20 and passes AbortSignal', async () => {
    const resp = makeReport();
    mockGet.mockResolvedValueOnce(resp);

    const ac = new AbortController();
    const out = await getTaskFlakinessReport(undefined, ac.signal);

    expect(out).toBe(resp);
    expect(mockGet).toHaveBeenCalledWith('/tasks/reliability/flakiness', {
      params: { days: DEFAULT_TASK_FLAKINESS_DAYS, limit: DEFAULT_TASK_FLAKINESS_LIMIT },
      signal: ac.signal,
    });

    mockGet.mockResolvedValueOnce(resp);
    await taskReliabilityApi.getFlakiness({ days: 30, limit: 10 });
    expect(mockGet).toHaveBeenLastCalledWith('/tasks/reliability/flakiness', {
      params: { days: 30, limit: 10 },
    });

    expect(taskReliabilityKeys.all).toEqual(['task-reliability']);
    expect(taskReliabilityKeys.flakiness()).toEqual(['task-reliability', 'flakiness', 14, 20]);
    expect(taskReliabilityKeys.flakiness({ days: 7, limit: 15 })).toEqual([
      'task-reliability',
      'flakiness',
      7,
      15,
    ]);
  });

  it('renders KPIs, flaky ranking table with score progress bars, executor skew badges, and 7d/14d/30d switching', async () => {
    mockGet.mockResolvedValueOnce(
      makeReport({
        summary: {
          analyzedTaskCount: 42,
          returnedTaskCount: 2,
          totalExecutionsAnalyzed: 860,
          flakyTaskCount: 2,
          criticalTaskCount: 1,
          executorSkewTaskCount: 1,
          highTimeoutTaskCount: 1,
          avgFlakinessScore: 68,
          truncated: true,
        },
      }),
    );

    render(<TaskFlakinessDrawer open onClose={() => {}} />);

    // 4 KPI 卡与截断提示
    expect(await screen.findByTestId('flakiness-kpis')).toBeTruthy();
    expect(screen.getByTestId('flakiness-truncated-alert')).toBeTruthy();
    expect(within(screen.getByTestId('kpi-flaky-tasks')).getByText('2')).toBeTruthy();
    expect(within(screen.getByTestId('kpi-avg-score')).getByText('68')).toBeTruthy();
    expect(within(screen.getByTestId('kpi-executor-skew')).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('kpi-high-timeout')).getByText('1')).toBeTruthy();

    // 排行表 + 抖动分进度条
    const scoreCell1 = screen.getByTestId('flakiness-score-cell-task-billing-sync-01');
    expect(within(scoreCell1).getByText('84')).toBeTruthy();
    const progressBar1 = within(scoreCell1).getByRole('progressbar');
    expect(progressBar1.getAttribute('aria-valuenow')).toBe('84');

    // 执行器偏斜告警徽标 vs 分布均衡标签
    const skewBadge = screen.getByTestId('executor-skew-badge-task-billing-sync-01');
    expect(skewBadge.textContent).toContain('worker-hz-03');
    expect(skewBadge.textContent).toContain('80%');
    expect(screen.getByTestId('executor-skew-balanced-task-report-digest-02')).toBeTruthy();

    // 切换「仅看执行器偏斜」过滤
    fireEvent.click(screen.getByTestId('skew-only-filter-btn'));
    expect(screen.queryByTestId('flakiness-score-cell-task-report-digest-02')).toBeNull();
    expect(screen.getByTestId('flakiness-score-cell-task-billing-sync-01')).toBeTruthy();

    // 清除筛选恢复全部
    fireEvent.click(screen.getByTestId('clear-flakiness-filters-btn'));
    expect(screen.getByTestId('flakiness-score-cell-task-report-digest-02')).toBeTruthy();

    // 切换 7d / 30d 窗口触发重新请求
    mockGet.mockResolvedValueOnce(makeReport({ windowDays: 7 }));
    fireEvent.click(within(screen.getByTestId('flakiness-window-segmented')).getByText('7 天'));
    await waitFor(() => {
      expect(mockGet).toHaveBeenLastCalledWith(
        '/tasks/reliability/flakiness',
        expect.objectContaining({ params: { days: 7, limit: 20 } }),
      );
    });

    mockGet.mockResolvedValueOnce(makeReport({ windowDays: 30 }));
    fireEvent.click(within(screen.getByTestId('flakiness-window-segmented')).getByText('30 天'));
    await waitFor(() => {
      expect(mockGet).toHaveBeenLastCalledWith(
        '/tasks/reliability/flakiness',
        expect.objectContaining({ params: { days: 30, limit: 20 } }),
      );
    });
  });

  it('displays recommended retry/backoff/timeout config card, switches selected task, and enforces honest copy feedback', async () => {
    const onNavigateTask = vi.fn();
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    mockGet.mockResolvedValueOnce(makeReport());

    render(<TaskFlakinessDrawer open onClose={() => {}} onNavigateTask={onNavigateTask} />);

    // 默认选中榜首任务 #1，展示执行器偏斜横幅 + 推荐重试/退避/超时三张卡 + Patch JSON
    expect(await screen.findByTestId('flakiness-recommendation-card')).toBeTruthy();
    expect(screen.getByTestId('rec-selected-task-name').textContent).toContain('billing-ledger-sync');
    expect(screen.getByTestId('selected-task-skew-alert')).toBeTruthy();
    expect(screen.getByTestId('rec-card-retry').textContent).toContain('3 次');
    expect(screen.getByTestId('rec-card-backoff').textContent).toContain('30s');
    expect(screen.getByTestId('rec-card-timeout').textContent).toContain('180s');
    expect(screen.getByTestId('rec-card-timeout').textContent).toContain('kill_retry');
    expect(screen.getByTestId('rec-executor-breakdown')).toBeTruthy();
    expect(screen.getByTestId('rec-patch-preview').textContent).toContain('"maxRetry": 3');
    expect(screen.getByTestId('rec-patch-preview').textContent).toContain('"retryDelay": 30');
    expect(screen.getByTestId('rec-patch-preview').textContent).toContain('"timeout": 180');

    // 复制成功：诚实反馈并切换按钮文案
    mockCopyText.mockResolvedValueOnce(true);
    const copyBtn = screen.getByTestId('copy-resilience-config-btn');
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledTimes(1);
      expect(mockCopyText.mock.calls[0][0]).toContain('"maxRetry": 3');
      expect(successSpy).toHaveBeenCalled();
    });
    expect(copyBtn.textContent).toContain('已复制配置');

    // 切换至第 2 个任务：偏斜横幅消失，推荐卡片更新为第 2 任务配置
    fireEvent.click(screen.getByTestId('select-task-btn-task-report-digest-02'));
    expect(screen.getByTestId('rec-selected-task-name').textContent).toContain('nightly-digest-export');
    expect(screen.queryByTestId('selected-task-skew-alert')).toBeNull();
    expect(screen.getByTestId('rec-card-retry').textContent).toContain('2 次');
    expect(screen.getByTestId('rec-card-backoff').textContent).toContain('20s');

    // 复制失败：不得置为已复制，必须弹 error toast
    mockCopyText.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('copy-resilience-config-btn'));
    await waitFor(() => {
      expect(errorSpy).toHaveBeenCalled();
    });
    expect(screen.getByTestId('copy-resilience-config-btn').textContent).not.toContain('已复制配置');

    // 点击「前往任务详情应用」触发 onNavigateTask
    fireEvent.click(screen.getByTestId('open-task-detail-btn'));
    expect(onNavigateTask).toHaveBeenCalledWith('task-report-digest-02');
  });

  it('handles error retry, healthy empty state, and zero-executions empty state', async () => {
    // 1. 首次报错
    mockGet.mockRejectedValueOnce(new Error('Reliability service timeout'));
    render(<TaskFlakinessDrawer open onClose={() => {}} />);
    expect(await screen.findByTestId('flakiness-error')).toBeTruthy();

    // 2. 点击重试 -> 返回健康无抖动态
    mockGet.mockResolvedValueOnce(
      makeReport({
        items: [],
        summary: {
          analyzedTaskCount: 18,
          returnedTaskCount: 0,
          totalExecutionsAnalyzed: 320,
          flakyTaskCount: 0,
          criticalTaskCount: 0,
          executorSkewTaskCount: 0,
          highTimeoutTaskCount: 0,
          avgFlakinessScore: 4,
          truncated: false,
        },
      }),
    );
    fireEvent.click(screen.getByTestId('retry-flakiness-btn'));
    expect(await screen.findByTestId('flakiness-healthy-empty')).toBeTruthy();

    // 3. 切换 7 天窗口 -> 返回零执行空态
    mockGet.mockResolvedValueOnce(
      makeReport({
        windowDays: 7,
        items: [],
        summary: {
          analyzedTaskCount: 0,
          returnedTaskCount: 0,
          totalExecutionsAnalyzed: 0,
          flakyTaskCount: 0,
          criticalTaskCount: 0,
          executorSkewTaskCount: 0,
          highTimeoutTaskCount: 0,
          avgFlakinessScore: 0,
          truncated: false,
        },
      }),
    );
    fireEvent.click(within(screen.getByTestId('flakiness-window-segmented')).getByText('7 天'));
    expect(await screen.findByTestId('flakiness-zero-empty')).toBeTruthy();
  });

  it('switches cleanly to English copy and renders in dark theme with zero AntD deprecation warnings', async () => {
    await setLanguage('en');
    mockGet.mockResolvedValueOnce(makeReport());
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ConfigProvider theme={{ algorithm: theme.darkAlgorithm }}>
        <TaskFlakinessDrawer open onClose={() => {}} />
      </ConfigProvider>,
    );

    expect(await screen.findByText('Scheduled Task Flakiness Radar')).toBeTruthy();
    expect(screen.getByText('Flaky Tasks')).toBeTruthy();
    expect(screen.getByText('Avg Flakiness Score')).toBeTruthy();
    expect(screen.getByText('Executor Skew Alerts')).toBeTruthy();
    expect(screen.getByText('High-Timeout Tasks')).toBeTruthy();
    expect(screen.getByText('Recommended Retry / Backoff / Timeout Config')).toBeTruthy();
    expect(screen.getByTestId('selected-task-skew-alert').textContent).toContain(
      'Executor worker-hz-03 failed 80% of runs vs healthy peer worker-hz-01 (10%).',
    );
    expect(screen.getByTestId('suggestion-item-retry_policy').textContent).toContain(
      'Increase maxRetry to absorb transient flips',
    );

    const allDiagnostics = [
      ...warnSpy.mock.calls.map((c) => String(c[0] ?? '')),
      ...errSpy.mock.calls.map((c) => String(c[0] ?? '')),
    ];
    const antdDeprecations = allDiagnostics.filter((msg) =>
      /deprecated|Warning: \[antd:/i.test(msg),
    );
    expect(antdDeprecations).toEqual([]);
  });
});
