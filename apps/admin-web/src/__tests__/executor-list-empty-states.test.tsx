/**
 * ExecutorListPage 错误态 / 空态分离回归（P2-3，真栈审计 report-b）。
 *
 * 反证口径（这些断言在修复前的代码上必须失败，不是「现状快照」）：
 *  - ExecutorCardGrid 忽略 loadError → 500 时仍渲染「无匹配执行器」+「安装第一个执行器」；
 *  - 无筛选真·空库仍用 execCard.empty → 卡片显示「无匹配执行器」而非「暂无执行器」；
 *  - 页头/面板恒用 onlineCount/executors.length → 错误态显示「0 / 0 台在线」；
 *  - 表格 locale.emptyText 无 error 分支 → 错误块旁出现 antd 默认「暂无数据」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ExecutorListPage from '../pages/ExecutorListPage';
import { ExecutorCardGrid } from '../components/executor/ExecutorCardGrid';
import { executorsApi, type Executor } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('../api/executors', () => ({
  executorsApi: {
    list: vi.fn(),
    getGroups: vi.fn(),
    getRuntimeConfig: vi.fn(),
    reloadConfig: vi.fn(),
    rotateToken: vi.fn(),
  },
}));
const mockedExecutors = vi.mocked(executorsApi, true);

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const NOW = Date.now();
const makeExecutor = (over: Partial<Executor>): Executor => ({
  id: 'ex-1',
  appName: 'alpha',
  address: '10.0.0.1:3002',
  status: 'online',
  cpuUsage: 10,
  memUsage: 20,
  runningTaskCount: 0,
  lastHeartbeat: new Date(NOW - 10_000).toISOString(),
  ...over,
});

const runtimeCfg = {
  heartbeatIntervalMs: 30000,
  heartbeatTimeoutMultiplier: 3,
  heartbeatTimeoutMs: 90000,
  staleOfflineConfirmations: 2,
  effectiveOfflineAfterMs: 180000,
  listLimit: 500,
  executorTotal: 1,
};

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/executors']}>
        <Routes>
          <Route path="/executors" element={<ExecutorListPage />} />
          <Route path="/executors/:id" element={<div>executor-detail-mock</div>} />
          <Route path="/executors/install" element={<div>install-wizard-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderGrid(props?: {
  emptyDescription?: string;
  loadError?: unknown;
  emptyExtra?: ReactNode;
}) {
  return render(
    <ExecutorCardGrid
      executors={[]}
      selectedIds={[]}
      onToggleSelect={() => {}}
      onOpenDetail={() => {}}
      staleTimeoutMs={90000}
      {...props}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('autoflow-lang', 'zh');
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  mockedExecutors.getGroups.mockResolvedValue([]);
  mockedExecutors.getRuntimeConfig.mockResolvedValue(runtimeCfg);
});

afterEach(() => {
  cleanup();
});

describe('ExecutorCardGrid 空态语义（P2-3）', () => {
  it('loadError 时不渲染空态（错误块在父级，不能重复/误导）', () => {
    const { container } = renderGrid({
      loadError: new Error('executor list 500'),
      emptyDescription: '暂无执行器',
      emptyExtra: <button type="button">安装第一个执行器</button>,
    });
    expect(container.querySelector('.ant-empty')).toBeNull();
    expect(screen.queryByText('暂无执行器')).toBeNull();
    expect(screen.queryByText('无匹配执行器')).toBeNull();
    expect(screen.queryByText('安装第一个执行器')).toBeNull();
  });

  it('无筛选真·空库用 emptyDescription「暂无执行器」，不是「无匹配执行器」', () => {
    renderGrid({
      emptyDescription: '暂无执行器',
      emptyExtra: <button type="button">安装第一个执行器</button>,
    });
    expect(screen.getByText('暂无执行器')).toBeTruthy();
    expect(screen.queryByText('无匹配执行器')).toBeNull();
    expect(screen.getByText('安装第一个执行器')).toBeTruthy();
  });

  it('有筛选无匹配用 emptyDescription「无匹配执行器」+ 清除筛选动作', () => {
    renderGrid({
      emptyDescription: '无匹配执行器',
      emptyExtra: <button type="button">清除筛选</button>,
    });
    expect(screen.getByText('无匹配执行器')).toBeTruthy();
    expect(screen.getByText('清除筛选')).toBeTruthy();
  });

  it('不传 emptyDescription 时保持 execCard.empty 默认值（兼容既有调用方）', () => {
    renderGrid();
    expect(screen.getByText('无匹配执行器')).toBeTruthy();
  });
});

describe('ExecutorListPage 错误态（P2-3）', () => {
  it('500（桌面表格）：统一错误块，无空态/0 占比，统计显示数量未知', async () => {
    mockedExecutors.list.mockRejectedValue(new Error('executor list 500'));
    renderPage();

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.getByText('执行器列表加载失败')).toBeTruthy();
    // 数量集中到页头，面板不再重复计数或在失败时回退到警示性零值。
    expect(screen.getByText('数量未知（加载失败）')).toBeTruthy();
    expect(document.querySelector('.cx-res-count')).toBeNull();
    expect(screen.queryByText(/0\s*\/\s*0\s*台在线/)).toBeNull();
    expect(screen.queryByText('无匹配执行器')).toBeNull();
    expect(screen.queryByText('安装第一个执行器')).toBeNull();
    expect(screen.queryByText('暂无执行器')).toBeNull();
    // Table locale.emptyText 必须显式 null，不落回 antd 默认空态
    expect(screen.queryByText('暂无数据')).toBeNull();
  });

  it('500（390 卡片视图）：错误块在，卡片不渲染空态/安装引导', async () => {
    localStorage.setItem('autoflow-ui07-executor-view', 'card');
    mockedExecutors.list.mockRejectedValue(new Error('executor list 500'));
    const { container } = renderPage();

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.getByText('数量未知（加载失败）')).toBeTruthy();
    expect(container.querySelector('.cx-res-count')).toBeNull();
    expect(container.querySelector('.ant-empty')).toBeNull();
    expect(screen.queryByText('无匹配执行器')).toBeNull();
    expect(screen.queryByText('安装第一个执行器')).toBeNull();
    expect(screen.queryByText(/0\s*\/\s*0\s*台在线/)).toBeNull();
  });
});

describe('ExecutorListPage 正常空态（P2-3）', () => {
  it('无筛选真·空库（卡片视图）：显示「暂无执行器」而非「无匹配执行器」', async () => {
    localStorage.setItem('autoflow-ui07-executor-view', 'card');
    mockedExecutors.list.mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText('暂无执行器')).toBeTruthy();
    expect(screen.queryByText('无匹配执行器')).toBeNull();
    expect(screen.getByText('安装第一个执行器')).toBeTruthy();
  });

  it('有筛选无匹配：显示「无匹配执行器」+「清除筛选」', async () => {
    mockedExecutors.list.mockResolvedValue([makeExecutor({})]);
    renderPage();
    await screen.findByText('alpha');

    fireEvent.change(screen.getByPlaceholderText('搜索名称、地址、分组'), {
      target: { value: '不存在的名字' },
    });

    expect(await screen.findByText('无匹配执行器')).toBeTruthy();
    // 工具条与空态各有一个「清除筛选」入口
    expect(screen.getAllByText('清除筛选').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('暂无执行器')).toBeNull();
  });
});
