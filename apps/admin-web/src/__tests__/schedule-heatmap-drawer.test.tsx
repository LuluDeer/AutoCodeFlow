// @vitest-environment jsdom
/**
 * INNOV-4 定时任务 24 小时并发热力图与一键错峰顾问单元测试（单测 / HTTP mock 级）。
 *
 * 覆盖：
 *  1. API 契约：GET /tasks/schedule-advisor/heatmap 的 hours/executorId/AbortSignal 透传与缓存键；
 *  2. 顶部 4 项核心 KPI 卡（启用任务数、24h 预计触发次数、峰值并发+高峰时段、预计削峰百分比）与未解析告警；
 *  3. 交互式 24 小时并发热力图（纯 SVG 柱阵 + 24 格 5 档热度色阶 + 悬停预览/点击锁定任务样本，兼容 string/object 样本）；
 *  4. 碰撞热点卡（严重度排序、整点/同执行器/同互斥组标签、并排当前 Cron -> 建议 Cron、一键复制诚实反馈）；
 *  5. 窗口/执行器筛选、无热点健康态、零任务空态、错误态重试、中英双语切换与暗色主题零 AntD 弃用告警。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { setLanguage } from '../i18n';
import { client } from '../api/client';
import {
  getScheduleHeatmap,
  scheduleAdvisorApi,
  scheduleAdvisorKeys,
  type ScheduleHeatmapHourBucket,
  type ScheduleHeatmapResponse,
} from '../api/scheduleAdvisor';
import { ScheduleHeatmapDrawer } from '../components/tasks/ScheduleHeatmapDrawer';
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

// jsdom 缺失 antd 依赖的 ResizeObserver / matchMedia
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

const mockGet = client.get as unknown as ReturnType<typeof vi.fn>;
const mockCopyText = copyText as unknown as ReturnType<typeof vi.fn>;

function make24Buckets(): ScheduleHeatmapHourBucket[] {
  return Array.from({ length: 24 }, (_, hour) => {
    const label = `${String(hour).padStart(2, '0')}:00`;
    if (hour === 0) {
      return {
        hour,
        label,
        runCount: 28,
        peakMinuteCount: 7,
        taskSample: [
          'nightly-etl-sync',
          {
            taskId: 'task-billing-01',
            taskName: 'billing-reconcile',
            cron: '0 0 * * *',
            runCount: 1,
          },
        ],
      };
    }
    if (hour === 3) {
      return {
        hour,
        label,
        runCount: 12,
        peakMinuteCount: 4,
        taskSample: ['warehouse-rollup', 'metrics-snapshot'],
      };
    }
    if (hour === 8) {
      return {
        hour,
        label,
        runCount: 6,
        peakMinuteCount: 2,
        taskSample: ['morning-digest'],
      };
    }
    if (hour === 14) {
      return {
        hour,
        label,
        runCount: 2,
        peakMinuteCount: 1,
        taskSample: ['health-probe'],
      };
    }
    return {
      hour,
      label,
      runCount: 0,
      peakMinuteCount: 0,
      taskSample: [],
    };
  });
}

function makeHeatmapResponse(
  overrides?: Partial<ScheduleHeatmapResponse>,
): ScheduleHeatmapResponse {
  return {
    generatedAt: '2026-12-26T10:00:00.000Z',
    windowHours: 24,
    totalScheduledTasks: 18,
    totalProjectedRuns: 432,
    peakConcurrency: 7,
    peakSlotLabel: '00:00',
    hourlyBuckets: make24Buckets(),
    hotspots: [
      {
        severity: 'high',
        minuteLabel: '03:15',
        concurrentCount: 4,
        mutexGroupId: 'db-archive-lock',
        affectedTasks: [
          {
            taskId: 'task-archive-02',
            taskName: 'orders-archive',
            currentCron: '15 3 * * *',
            suggestedCron: '22 3 * * *',
            reasonZh: '同互斥组 db-archive-lock 在 03:15 排队争抢，延后 7 分钟可避免串行等待。',
            reasonEn: 'Mutex group db-archive-lock contends at 03:15; shifting +7m eliminates queueing.',
          },
        ],
      },
      {
        severity: 'critical',
        minuteLabel: '00:00',
        concurrentCount: 7,
        executorId: 'exec-worker-01',
        affectedTasks: [
          {
            taskId: 'task-billing-01',
            taskName: 'billing-reconcile',
            currentCron: '0 0 * * *',
            suggestedCron: '7 0 * * *',
            reasonZh: '整点 00:00 同执行器 exec-worker-01 并发达 7，错峰至 00:07 可显著削峰。',
            reasonEn: 'Top-of-hour burst on exec-worker-01 (7 concurrent); staggering to 00:07 lowers peak load.',
          },
          {
            taskId: 'task-etl-01',
            taskName: 'nightly-etl-sync',
            currentCron: '0 0 * * *',
            suggestedCron: '13 0 * * *',
            reasonZh: '与账单任务同落 00:00，迁移至 00:13 平衡执行器 CPU 负载。',
            reasonEn: 'Collides with billing job at 00:00; shifting to 00:13 balances executor CPU.',
          },
        ],
      },
    ],
    estimatedPeakReductionPct: 43,
    unparseableTasksCount: 2,
    ...overrides,
  };
}

describe('scheduleAdvisorApi contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getScheduleHeatmap defaults to hours=24 and omits blank executorId', async () => {
    const payload = makeHeatmapResponse();
    mockGet.mockResolvedValueOnce(payload);

    const res = await getScheduleHeatmap();

    expect(res).toBe(payload);
    expect(mockGet).toHaveBeenCalledWith('/tasks/schedule-advisor/heatmap', {
      params: { hours: 24 },
    });
  });

  it('getScheduleHeatmap passes custom hours, trimmed executorId, and AbortSignal', async () => {
    const payload = makeHeatmapResponse({ windowHours: 48 });
    mockGet.mockResolvedValueOnce(payload);
    const ac = new AbortController();

    const res = await getScheduleHeatmap(
      { hours: 48, executorId: '  exec-worker-01  ' },
      ac.signal,
    );

    expect(res).toBe(payload);
    expect(mockGet).toHaveBeenCalledWith('/tasks/schedule-advisor/heatmap', {
      params: { hours: 48, executorId: 'exec-worker-01' },
      signal: ac.signal,
    });
  });

  it('exposes scheduleAdvisorApi.getHeatmap alias and stable query keys', () => {
    expect(scheduleAdvisorApi.getHeatmap).toBe(getScheduleHeatmap);
    expect(scheduleAdvisorKeys.heatmap()).toEqual(['schedule-advisor', 'heatmap', 24, '']);
    expect(scheduleAdvisorKeys.heatmap({ hours: 12, executorId: 'exec-1' })).toEqual([
      'schedule-advisor',
      'heatmap',
      12,
      'exec-1',
    ]);
  });
});

describe('ScheduleHeatmapDrawer', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await setLanguage('zh');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('switches projection window (12h / 48h) and re-fetches with updated hours', async () => {
    mockGet.mockResolvedValueOnce(makeHeatmapResponse());
    render(<ScheduleHeatmapDrawer open onClose={() => {}} />);

    await screen.findByTestId('heatmap-svg-bars');

    // 点击 48h 分段按钮 -> 携带 hours: 48 重新拉取
    mockGet.mockResolvedValueOnce(makeHeatmapResponse({ windowHours: 48 }));
    fireEvent.click(screen.getByText('48h'));

    await waitFor(() => {
      expect(mockGet).toHaveBeenLastCalledWith(
        '/tasks/schedule-advisor/heatmap',
        expect.objectContaining({
          params: { hours: 48 },
        }),
      );
    });
  });

  it('fetches 24h heatmap on open, renders 4 KPIs, 5-level heatmap cells, and interactive task samples', async () => {
    mockGet.mockResolvedValueOnce(makeHeatmapResponse());
    const onNavigateTask = vi.fn();

    render(
      <ScheduleHeatmapDrawer
        open
        onClose={() => {}}
        onNavigateTask={onNavigateTask}
      />,
    );

    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        '/tasks/schedule-advisor/heatmap',
        expect.objectContaining({
          params: { hours: 24 },
          signal: expect.any(AbortSignal),
        }),
      );
    });

    // 4 项核心 KPI 卡
    const kpiTasks = await screen.findByTestId('kpi-total-tasks');
    expect(within(kpiTasks).getByText('18')).toBeTruthy();

    const kpiRuns = screen.getByTestId('kpi-projected-runs');
    expect(within(kpiRuns).getByText('432')).toBeTruthy();

    const kpiPeak = screen.getByTestId('kpi-peak-concurrency');
    expect(within(kpiPeak).getByText('7')).toBeTruthy();
    expect(within(kpiPeak).getByText('高峰时段 00:00')).toBeTruthy();

    const kpiReduction = screen.getByTestId('kpi-peak-reduction');
    expect(within(kpiReduction).getByText('-43%')).toBeTruthy();

    // 未解析告警条
    expect(screen.getByTestId('unparseable-tasks-alert')).toBeTruthy();

    // 纯 SVG 柱阵与 24 个小时格（含 5 档色阶 0..4）
    expect(screen.getByTestId('heatmap-svg-bars')).toBeTruthy();
    expect(screen.getByTestId('heatmap-hour-cell-0').getAttribute('data-heat-level')).toBe('4');
    expect(screen.getByTestId('heatmap-hour-cell-3').getAttribute('data-heat-level')).toBe('3');
    expect(screen.getByTestId('heatmap-hour-cell-8').getAttribute('data-heat-level')).toBe('2');
    expect(screen.getByTestId('heatmap-hour-cell-14').getAttribute('data-heat-level')).toBe('1');
    expect(screen.getByTestId('heatmap-hour-cell-1').getAttribute('data-heat-level')).toBe('0');

    // 默认自动定位到高峰 00:00 并展示 string 与 object 两种任务样本
    const detail = screen.getByTestId('heatmap-hour-detail');
    expect(detail.getAttribute('data-active-hour')).toBe('0');
    expect(within(detail).getByText('nightly-etl-sync')).toBeTruthy();
    expect(within(detail).getByText('billing-reconcile')).toBeTruthy();
    expect(within(detail).getByText('0 0 * * *')).toBeTruthy();

    // 悬停 03:00 立即预览该时段样本
    fireEvent.mouseEnter(screen.getByTestId('heatmap-hour-cell-3'));
    expect(screen.getByTestId('heatmap-hour-detail').getAttribute('data-active-hour')).toBe('3');
    expect(within(screen.getByTestId('heatmap-hour-detail')).getByText('warehouse-rollup')).toBeTruthy();

    // 点击锁定空闲 01:00，移走鼠标后仍保持锁定并展示错峰空档提示
    fireEvent.click(screen.getByTestId('heatmap-hour-cell-1'));
    fireEvent.mouseLeave(screen.getByTestId('heatmap-hour-cell-1'));
    expect(screen.getByTestId('heatmap-hour-detail').getAttribute('data-active-hour')).toBe('1');
    expect(
      within(screen.getByTestId('heatmap-hour-detail')).getByText(/适合作为错峰迁移的目标空档/),
    ).toBeTruthy();
  });

  it('sorts hotspots by severity, displays side-by-side Cron diff, and copies suggested Cron honestly', async () => {
    mockGet.mockResolvedValueOnce(makeHeatmapResponse());
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    const onNavigateTask = vi.fn();

    render(
      <ScheduleHeatmapDrawer
        open
        onClose={() => {}}
        onNavigateTask={onNavigateTask}
      />,
    );

    const hotspotCards = await screen.findAllByTestId('schedule-hotspot-card');
    expect(hotspotCards).toHaveLength(2);
    // critical 必须排在 high 之前
    expect(hotspotCards[0].getAttribute('data-severity')).toBe('critical');
    expect(hotspotCards[1].getAttribute('data-severity')).toBe('high');

    // 热点上下文标识：整点扎堆、同执行器、同互斥组
    expect(within(hotspotCards[0]).getByText('整点扎堆')).toBeTruthy();
    expect(within(hotspotCards[0]).getByText('同执行器: exec-worker-01')).toBeTruthy();
    expect(within(hotspotCards[1]).getByText('同互斥组: db-archive-lock')).toBeTruthy();

    // 并排当前 Cron -> 建议错峰 Cron
    expect(
      within(screen.getByTestId('current-cron-task-billing-01')).getByText('0 0 * * *'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('suggested-cron-task-billing-01')).getByText('7 0 * * *'),
    ).toBeTruthy();
    expect(screen.getByTestId('stagger-reason-task-billing-01').textContent).toContain('00:07');

    // 一键复制成功
    mockCopyText.mockResolvedValueOnce(true);
    const copyBtn = screen.getByTestId('copy-suggested-cron-task-billing-01');
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledWith('7 0 * * *');
      expect(successSpy).toHaveBeenCalledWith('已复制建议 Cron: 7 0 * * *');
    });
    expect(copyBtn.textContent).toContain('已复制');

    // 剪贴板诚实性（UX-04）：复制失败不得置已复制，必须报 error
    mockCopyText.mockResolvedValueOnce(false);
    const failCopyBtn = screen.getByTestId('copy-suggested-cron-task-archive-02');
    fireEvent.click(failCopyBtn);

    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledWith('22 3 * * *');
      expect(errorSpy).toHaveBeenCalled();
    });
    expect(failCopyBtn.textContent).not.toContain('已复制');

    // 点击任务名触发导航回调
    fireEvent.click(within(screen.getByTestId('hotspot-task-row-task-billing-01')).getByText('billing-reconcile'));
    expect(onNavigateTask).toHaveBeenCalledWith('task-billing-01');
  });

  it('filters by executorId and supports healthy empty hotspots, zero tasks, and error retry', async () => {
    // 1. 首次报错
    mockGet.mockRejectedValueOnce(new Error('Network unavailable'));
    render(<ScheduleHeatmapDrawer open onClose={() => {}} />);

    expect(await screen.findByTestId('schedule-heatmap-error')).toBeTruthy();

    // 2. 点击重试 -> 返回健康无热点状态
    mockGet.mockResolvedValueOnce(
      makeHeatmapResponse({
        hotspots: [],
        estimatedPeakReductionPct: 0,
        unparseableTasksCount: 0,
      }),
    );
    fireEvent.click(screen.getByTestId('retry-heatmap-btn'));
    expect(await screen.findByTestId('schedule-hotspots-empty')).toBeTruthy();
    expect(screen.queryByTestId('unparseable-tasks-alert')).toBeNull();

    // 3. 输入 executorId 筛选 -> 触发带 executorId 的二次请求并返回零任务空态
    mockGet.mockResolvedValueOnce(
      makeHeatmapResponse({
        totalScheduledTasks: 0,
        totalProjectedRuns: 0,
        peakConcurrency: 0,
        peakSlotLabel: null,
        hotspots: [],
        estimatedPeakReductionPct: 0,
        unparseableTasksCount: 0,
      }),
    );
    fireEvent.change(screen.getByTestId('executor-filter-input'), {
      target: { value: 'exec-gpu-99' },
    });
    fireEvent.click(screen.getByTestId('apply-executor-filter-btn'));

    await waitFor(() => {
      expect(mockGet).toHaveBeenLastCalledWith(
        '/tasks/schedule-advisor/heatmap',
        expect.objectContaining({
          params: { hours: 24, executorId: 'exec-gpu-99' },
        }),
      );
    });
    expect(await screen.findByTestId('schedule-heatmap-empty')).toBeTruthy();
  });

  it('switches cleanly to English copy and renders in dark theme without AntD deprecation warnings', async () => {
    await setLanguage('en');
    mockGet.mockResolvedValueOnce(makeHeatmapResponse());
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ConfigProvider theme={{ algorithm: theme.darkAlgorithm }}>
        <ScheduleHeatmapDrawer open onClose={() => {}} />
      </ConfigProvider>,
    );

    expect(
      await screen.findByText('Schedule Concurrency Heatmap & Stagger Advisor'),
    ).toBeTruthy();
    expect(screen.getByText('Active Scheduled Tasks')).toBeTruthy();
    expect(screen.getByText('Projected Runs (24h)')).toBeTruthy();
    expect(screen.getByText('Peak Concurrency')).toBeTruthy();
    expect(screen.getByText('Est. Peak Reduction')).toBeTruthy();
    expect(
      screen.getByTestId('stagger-reason-task-billing-01').textContent,
    ).toContain('Top-of-hour burst on exec-worker-01');
    expect(
      screen.getByTestId('copy-suggested-cron-task-billing-01').textContent,
    ).toContain('Copy Suggested Cron');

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
