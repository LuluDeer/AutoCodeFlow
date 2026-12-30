/**
 * 执行器域已确证缺陷定向回归（#1 磁盘 / #2 批量 queued / #3 推送截断 /
 * #4 安装命令错误码 / #5 在线状态可访问名 / #6 任务计数未上报 /
 * #7 数字精度：百分比越界与 NaN/Infinity 兜底）。
 *
 * 只跑本文件：pnpm vitest run src/__tests__/executor-defects-fix.test.tsx
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';

import DeployExecutorOption from '../components/executor/DeployExecutorOption';
import ResourceMetricList from '../components/executor/ResourceMetricList';
import {
  runBatch, reportReloadSummary, confirmBatchReloadConfig,
} from '../components/executor/batchActions';
import ExecutorDetailPage from '../pages/ExecutorDetailPage';
import ExecutorPackagesPage from '../pages/ExecutorPackagesPage';
import { installCmdFailureContent } from '../pages/ExecutorListPage';
import { executorsApi } from '../api/executors';
import { listPackages, pushPackage } from '../api/executor-packages';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';
import type { Executor } from '../api/executors';
import type { ExecutorPackage } from '../api/executor-packages';

// 全量方法桩：三个页面共享同一 mock，缺方法会在渲染时直接崩（不是本次缺陷）。
vi.mock('../api/executors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/executors')>();
  return {
    ...actual,
    executorsApi: {
      list: vi.fn(), get: vi.fn(), getMetrics: vi.fn(), getExecutions: vi.fn(),
      getRuntimeConfig: vi.fn(), getGroups: vi.fn(), update: vi.fn(),
      reloadConfig: vi.fn(), rotateToken: vi.fn(), remove: vi.fn(),
      removalImpact: vi.fn(), setOffline: vi.fn(),
    },
  };
});
vi.mock('../api/executor-packages', () => ({
  listPackages: vi.fn(), uploadPackage: vi.fn(), deletePackage: vi.fn(),
  pushPackage: vi.fn(), deprecatePackage: vi.fn(), activatePackage: vi.fn(),
  downloadPackage: vi.fn(),
}));
vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// 测试进程语言钉 zh；新增 key 未进 locales 时 i18next 返回 key 本身。
// fakeT 把插值参数序列化进返回值，便于断言「入队台数」确实传到了文案。
const fakeT = ((key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${JSON.stringify(params)}` : key) as unknown as TFunction;

const NOW = Date.now();
const makeExecutor = (over: Partial<Executor> = {}): Executor => ({
  id: 'ex-1', appName: 'alpha', address: '10.0.0.1:3002', status: 'online',
  cpuUsage: 12.5, memUsage: 40.1, runningTaskCount: 0,
  lastHeartbeat: new Date(NOW - 10_000).toISOString(),
  ...over,
});

const runtimeConfig = {
  heartbeatIntervalMs: 30_000, heartbeatTimeoutMultiplier: 3, heartbeatTimeoutMs: 90_000,
  staleOfflineConfirmations: 2, effectiveOfflineAfterMs: 180_000,
  listLimit: 500, executorTotal: 3,
};

function wrap(ui: ReactNode, initial = '/') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initial]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const findBtn = (root: ParentNode, text: string): HTMLButtonElement | null =>
  (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === text,
  ) ?? null;

const statValue = (title: string): string =>
  screen.getByText(title).closest('.ant-statistic')?.querySelector('.ant-statistic-content')?.textContent ?? '';

const packageRow: ExecutorPackage = {
  id: 'pkg-1', name: 'python-runner', version: '1.0.0', type: 'python', platform: 'linux',
  fileSize: 1024, checksum: 'sha256', changelog: '', status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(executorsApi.get).mockResolvedValue(makeExecutor());
  vi.mocked(executorsApi.getMetrics).mockResolvedValue({
    executor: { id: 'ex-1', address: '10.0.0.1:3002', status: 'online' },
    sevenDayStats: { totalExecutions: 0, successful: 0, failed: 0, successRate: 0, averageDurationMs: 0 },
    current: { runningTaskCount: 0 }, history: [],
  } as never);
  vi.mocked(executorsApi.getExecutions).mockResolvedValue({ total: 0, items: [] });
  vi.mocked(executorsApi.getRuntimeConfig).mockResolvedValue(runtimeConfig);
  vi.mocked(executorsApi.list).mockResolvedValue([]);
  vi.mocked(listPackages).mockResolvedValue({ items: [packageRow], total: 1 });
});

afterEach(() => {
  cleanup();
  confirmModal.destroyAll();
  message.destroy();
  vi.restoreAllMocks();
});

describe('#1 磁盘使用率缺失不得谎报健康', () => {
  it('diskUsage 未上报时显示「未上报」，且没有绿色 0% 进度条', async () => {
    wrap(
      <Routes><Route path="/executors/:id" element={<ExecutorDetailPage />} /></Routes>,
      '/executors/ex-1',
    );
    await screen.findByText('磁盘使用率');
    expect(statValue('磁盘使用率')).toContain('未上报');
    expect(statValue('磁盘使用率')).not.toContain('0');
    const diskCol = screen.getByText('磁盘使用率').closest('.ant-col');
    expect(diskCol?.querySelector('.ant-progress')).toBeNull();
  });

  it('diskUsage 有值时仍按百分比 + 进度条渲染（无回归）', async () => {
    vi.mocked(executorsApi.get).mockResolvedValue(makeExecutor({ diskUsage: 42 }));
    wrap(
      <Routes><Route path="/executors/:id" element={<ExecutorDetailPage />} /></Routes>,
      '/executors/ex-1',
    );
    await screen.findByText('磁盘使用率');
    expect(statValue('磁盘使用率')).toContain('42');
    const diskCol = screen.getByText('磁盘使用率').closest('.ant-col');
    expect(diskCol?.querySelector('.ant-progress')).not.toBeNull();
  });
});

describe('#6 任务计数缺失显示未上报', () => {
  it('totalTaskCount / failedTaskCount 缺失时不显示 0', async () => {
    wrap(
      <Routes><Route path="/executors/:id" element={<ExecutorDetailPage />} /></Routes>,
      '/executors/ex-1',
    );
    await screen.findByText('总执行任务数');
    expect(statValue('总执行任务数')).toContain('未上报');
    expect(statValue('失败任务数')).toContain('未上报');
    expect(statValue('总执行任务数')).not.toContain('0');
    expect(statValue('失败任务数')).not.toContain('0');
  });
});

describe('#2 批量热更 queued 与单机同口径', () => {
  it('runBatch 保留 queued:true 台数，汇总文案数量逐字一致', async () => {
    const exs = [
      makeExecutor({ id: 'a' }), makeExecutor({ id: 'b' }), makeExecutor({ id: 'c' }),
    ];
    const summary = await runBatch(
      exs,
      async (ex) => (ex.id === 'a' || ex.id === 'b' ? { queued: true, commandId: 'cmd' } : {}),
      'fail',
    );
    expect(summary.total).toBe(3);
    expect(summary.succeeded).toBe(3);
    expect(summary.queued).toBe(2);
    const spy = vi.spyOn(message, 'success');
    reportReloadSummary(summary, fakeT);
    expect(spy).toHaveBeenCalledWith('execList.batchReloadQueued:{"queued":2,"pushed":1,"total":3}');
  });

  it('批量确认流程读 reloadConfig 响应体，fulfilled 不全报「已推送」', async () => {
    vi.mocked(executorsApi.reloadConfig).mockImplementation(async (id) =>
      id === 'a' ? { queued: true, commandId: 'cmd' } : {},
    );
    const confirmSpy = vi.spyOn(confirmModal, 'confirm');
    const okSpy = vi.spyOn(message, 'success');
    confirmBatchReloadConfig({
      executors: [makeExecutor({ id: 'a' }), makeExecutor({ id: 'b' })], t: fakeT,
    });
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    await confirmSpy.mock.calls[0][0].onOk!();
    await waitFor(() => expect(executorsApi.reloadConfig).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(okSpy).toHaveBeenCalledWith('execList.batchReloadQueued:{"queued":1,"pushed":1,"total":2}'),
    );
  });
});

describe('#3 推送全部在线的 500 行静默截断', () => {
  it('在线数超上限时弹窗明示截断并禁用「全部在线」', async () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      id: `ex-${i}`, appName: `ex-${i}`, address: `10.0.0.${i}:3002`, status: 'online',
    })) as Executor[];
    vi.mocked(executorsApi.list).mockResolvedValue(many);
    vi.mocked(executorsApi.getRuntimeConfig).mockResolvedValue({ ...runtimeConfig, executorTotal: 620 });
    render(<ExecutorPackagesPage />);
    await screen.findByText('python-runner');
    fireEvent.click(document.querySelector('.anticon-send')!.closest('button')!);
    await waitFor(() => expect(document.querySelector('.ant-alert-warning')).toBeTruthy());
    // locales 由主控独占：未补 key 时 t() 返回 key，补完后返回带插值数字文案，两种都认。
    const alertText = document.querySelector('.ant-alert-warning')?.textContent ?? '';
    const shown = alertText.includes('execList.pushTruncated')
      || (alertText.includes('500') && alertText.includes('620'));
    expect(shown).toBe(true);
    const startBtn = findBtn(document.body, '开始推送');
    expect(startBtn?.disabled).toBe(true);
    fireEvent.click(startBtn!);
    expect(pushPackage).not.toHaveBeenCalled();
  });
});

describe('#4 安装命令错误码读取顶层', () => {
  it('顶层 EXECUTOR_INSTALL_CMD_NOT_CONFIGURED → notConfigured', () => {
    expect(installCmdFailureContent(
      { errorCode: 'EXECUTOR_INSTALL_CMD_NOT_CONFIGURED', __status: 503 }, fakeT,
    )).toBe('execList.installCmdFail.notConfigured');
  });

  it('其它 5xx → 通用服务指引', () => {
    expect(installCmdFailureContent(
      { errorCode: 'INTERNAL_SERVER_ERROR', __status: 500 }, fakeT,
    )).toBe('execList.installCmdFail.content');
  });
});

describe('#5 部署选项在线状态读屏可见', () => {
  const option = (status: string) => ({
    id: 'ex-1', appName: 'alpha', address: '10.0.0.1:3002', status,
    runningTaskCount: 1, maxConcurrentTasks: 10,
  });

  it('在线 / 离线 Badge 均有 role=img 可访问名', () => {
    wrap(<DeployExecutorOption executor={option('online')} />);
    expect(screen.getByRole('img', { name: '在线' })).toBeTruthy();
    cleanup();
    wrap(<DeployExecutorOption executor={option('offline')} />);
    expect(screen.getByRole('img', { name: '离线' })).toBeTruthy();
  });

  it('容量容器是 role=img 而非裸 div 的 aria-label', () => {
    wrap(<DeployExecutorOption executor={option('online')} />);
    expect(screen.getAllByRole('img').some(
      (n) => (n.getAttribute('aria-label') ?? '').includes('已占槽位'),
    )).toBe(true);
  });
});

describe('#7 数字精度：百分比越界与 NaN/Infinity 兜底', () => {
  it('【反证】资源指标条：NaN 走未上报占位，越界值与进度条同源钳到 [0,100]', () => {
    wrap(<ResourceMetricList executor={makeExecutor({
      cpuUsage: Number.NaN, memUsage: 120, diskUsage: -5,
    })} />);

    const values = Array.from(document.querySelectorAll('.cx-res-metric-value'))
      .map((n) => n.textContent ?? '');
    // CPU=NaN 不再渲染 "NaN%"；与 null/undefined 同走诚实占位（无百分号）。
    expect(values[0]).not.toContain('NaN');
    expect(values[0]).not.toContain('%');
    // 内存 120 / 磁盘 -5：文本与进度条同一钳制口径（旧实现文本仍是 120%/-5%）。
    expect(values[1]).toBe('100%');
    expect(values[2]).toBe('0%');
    const widths = Array.from(document.querySelectorAll('.cx-res-metric-fill'))
      .map((n) => (n as HTMLElement).style.width);
    expect(widths).toContain('100%');
    expect(widths).toContain('0%');
    expect(widths.join(' ')).not.toContain('NaN');
  });

  it('【正向】资源指标条：正常 0–100 区间逐字不变（无回归）', () => {
    wrap(<ResourceMetricList executor={makeExecutor({
      cpuUsage: 30, memUsage: 50, diskUsage: 70,
    })} />);
    const values = Array.from(document.querySelectorAll('.cx-res-metric-value'))
      .map((n) => n.textContent ?? '');
    expect(values).toEqual(['30%', '50%', '70%']);
  });

  it('【反证】详情页摘要头负载：NaN/越界值不渲染 NaN% / 120%', async () => {
    vi.mocked(executorsApi.get).mockResolvedValue(makeExecutor({
      cpuUsage: Number.NaN, memUsage: 120,
    }));
    wrap(
      <Routes><Route path="/executors/:id" element={<ExecutorDetailPage />} /></Routes>,
      '/executors/ex-1',
    );
    const head = await screen.findByTestId('executor-summary-head');
    expect(head.textContent).not.toContain('NaN');
    expect(head.textContent).not.toContain('120%');
    expect(head.textContent).toContain('100%');
  });

  it('【正向】详情页摘要头负载：正常区间保持 max(cpu,mem) 口径', async () => {
    vi.mocked(executorsApi.get).mockResolvedValue(makeExecutor({
      cpuUsage: 12.5, memUsage: 40.1,
    }));
    wrap(
      <Routes><Route path="/executors/:id" element={<ExecutorDetailPage />} /></Routes>,
      '/executors/ex-1',
    );
    const head = await screen.findByTestId('executor-summary-head');
    expect(head.textContent).toContain('40%');
    expect(head.textContent).not.toContain('NaN');
  });
});
