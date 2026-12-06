/**
 * ExecutorListPage 移动视口三态回归（Round 24 遗留 P2-3）。
 *
 * 验收口径（≤768px 强制卡片视图）：
 *  · 加载中 → PageSkeleton（data-testid="page-skeleton"），绝不说「暂无」；
 *  · 读失败 → 页内 StateError + 重试，ExecutorCardGrid 抑制空态，绝不退化成「暂无执行器」；
 *  · 真空列表 → Empty「暂无执行器」（+ ADMIN 安装入口）。
 *
 * 三例共同钉死：matchMedia('(max-width: 768px)').matches === true ⇒ 页面走移动端分支，
 * 桌面记忆的视图模式被 isMobile 覆盖（视图切换控件隐藏）——断言的就是真·移动路径。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ExecutorListPage from '../pages/ExecutorListPage';
import { executorsApi } from '../api/executors';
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

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API（既有页面测试先例 shim）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/** 移动视口：只让 (max-width: 768px) 命中，其它断点查询保持 false（与真机一致）。 */
const MOBILE_QUERY = '(max-width: 768px)';
function stubMobileViewport() {
  window.matchMedia = ((query: string) => ({
    matches: query === MOBILE_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const runtimeCfg = {
  heartbeatIntervalMs: 30000,
  heartbeatTimeoutMultiplier: 3,
  heartbeatTimeoutMs: 90000,
  staleOfflineConfirmations: 2,
  effectiveOfflineAfterMs: 180000,
  listLimit: 500,
  executorTotal: 0,
};

/** 请求永不 resolve：停在首屏 loading，用于钉死「加载中 ≠ 空」。 */
function never(): Promise<never> {
  return new Promise(() => {});
}

function renderMobilePage() {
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

beforeEach(() => {
  stubMobileViewport();
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('autoflow-lang', 'zh');
  // 桌面记忆刻意留成 table：移动端必须靠 isMobile 覆盖它，正好验证走的是移动分支
  localStorage.setItem('autoflow-ui07-executor-view', 'table');
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(executorsApi.getGroups).mockResolvedValue([]);
  vi.mocked(executorsApi.getRuntimeConfig).mockResolvedValue(runtimeCfg);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('ExecutorListPage 移动视口三态（P2-3 / Round 24）', () => {
  it('加载中：显示骨架，且无「暂无执行器 / 无匹配执行器」空态文案', () => {
    vi.mocked(executorsApi.list).mockImplementation(never);
    renderMobilePage();

    // 移动端确实生效：桌面记忆为 table，但视图切换控件隐藏 ⇒ isMobile 已覆盖
    expect(screen.queryByTestId('executor-view-toggle')).toBeNull();
    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByText('暂无执行器')).toBeNull();
    expect(screen.queryByText('无匹配执行器')).toBeNull();
    expect(screen.queryByTestId('state-error')).toBeNull();
  });

  it('读取失败：页内 StateError + 重试，绝不退化成「暂无执行器」', async () => {
    vi.mocked(executorsApi.list).mockRejectedValue(new Error('executor list 500'));
    renderMobilePage();

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.getByText('执行器列表加载失败')).toBeTruthy();
    // 卡片在 loadError 下必须抑制空态（错误块由父级渲染，不能重复/误导）
    expect(screen.queryByText('暂无执行器')).toBeNull();
    expect(screen.queryByText('无匹配执行器')).toBeNull();
    expect(screen.queryByText('安装第一个执行器')).toBeNull();
    expect(screen.queryByText('暂无数据')).toBeNull();
    expect(screen.queryByTestId('page-skeleton')).toBeNull();
    // 重试入口真实可点：点击后重新拉取列表
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));
    await waitFor(() => {
      expect(vi.mocked(executorsApi.list)).toHaveBeenCalledTimes(2);
    });
  });

  it('真空列表：显示空态「暂无执行器」+ 安装入口，无骨架/错误块', async () => {
    vi.mocked(executorsApi.list).mockResolvedValue([]);
    renderMobilePage();

    expect(await screen.findByText('暂无执行器')).toBeTruthy();
    expect(screen.getByText('安装第一个执行器')).toBeTruthy();
    expect(screen.queryByText('无匹配执行器')).toBeNull();
    expect(screen.queryByTestId('page-skeleton')).toBeNull();
    expect(screen.queryByTestId('state-error')).toBeNull();
  });
});
