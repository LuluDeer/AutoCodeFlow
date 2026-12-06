// @vitest-environment jsdom
/**
 * 应用详情 · 关联任务 Tab 移动端卡片视图（owner-web-appdetail-tasks）。
 *
 * ## 反证（旧代码必红）
 *
 * 改动前 `TasksTab` 没有任何 `isMobile` 分支：390/768 下仍渲染桌面
 * `<Table virtual scroll={{ y: 400 }}>`，且不存在 `app-detail-tasks-mobile-list`。
 * 本文件把 `useIsMobile` 依赖的 `(max-width: 768px)` 媒体查询桩设为命中，
 * 断言移动列表存在、`.ant-table` 不存在、任务名 Link/状态/触发/运行时可见——
 * 旧实现会渲染 `.ant-table` 且没有移动列表，第一条断言即失败。
 *
 * ## 桌面回归
 *
 * >768px 时仍渲染桌面 Table（virtual/scroll.y 行为不变），且不渲染移动列表。
 *
 * mock 口径对齐 `application-detail.test.tsx`（applicationsApi / tasksApi / aiApi
 * + AppDeploymentPage 整页替身），避免子资源请求噪音。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ApplicationDetailPage from '../pages/ApplicationDetailPage';
import { applicationsApi, type Application } from '../api/applications';
import { tasksApi, type Task } from '../api/tasks';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  applicationsApi: {
    get: vi.fn(),
    update: vi.fn(),
    syncTasks: vi.fn(),
    getVersionHistory: vi.fn(),
    getReleases: vi.fn(),
    getDeploymentEvents: vi.fn(),
    setCurrentVersion: vi.fn(),
    deployVersion: vi.fn(),
  },
  deploymentsApi: { list: vi.fn() },
}));
vi.mock('../api/tasks', () => ({
  tasksApi: { list: vi.fn() },
}));
vi.mock('../api/ai', () => ({
  aiApi: { analyzeApp: vi.fn() },
}));
vi.mock('../pages/AppDeploymentPage', () => ({
  default: () => <div data-testid="app-deployment-mock">deployments-mock</div>,
}));

const mockedApps = vi.mocked(applicationsApi, true);
const mockedTasks = vi.mocked(tasksApi, true);

// jsdom 缺失 antd 依赖的浏览器 API（仓库既有测试同款 shim）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

/**
 * 只让 `useIsMobile` 的 `(max-width: 768px)` 查询命中，其余 antd 响应式查询
 * 保持 false——否则会把 antd 的 xs/md 断点也一起打乱。
 */
function setViewportMobile(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: matches && query.includes('max-width: 768px'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const appFixture: Application = {
  id: 'app-1',
  name: 'demo-app',
  version: '1.2.0',
  runtime: 'python',
  status: 'active',
  description: '演示应用',
  gitRepo: 'https://github.com/acme/demo.git',
  gitBranch: 'main',
  gitCommit: 'abcdef1234567890',
  entrypoint: 'src/main.py',
  createdAt: '2026-09-01T08:00:00Z',
  updatedAt: '2026-09-07T08:00:00Z',
};

const taskFixture: Task = {
  id: 'task-1',
  name: 'demo 任务',
  runtime: 'python',
  entrypoint: 'src/main.py',
  status: 'active',
  triggerType: 'cron',
  cronExpression: '0 2 * * *',
  maxRetry: 3,
  timeout: 300,
  createdAt: '2026-09-01T08:00:00Z',
  updatedAt: '2026-09-07T08:00:00Z',
};

const eventFixture = {
  id: 'ev-1',
  applicationId: 'app-1',
  deploymentId: 'dep-1',
  executorId: 'ex-1',
  executorAddress: '10.0.0.1:3001',
  eventType: 'deploy',
  deployedVersion: '1.2.0',
  triggerType: 'manual',
  operator: 'root',
  detail: {},
  createdAt: '2026-09-07T08:00:00Z',
};

/** 非当前版本行（1.1.0 ≠ app.version 1.2.0）⇒ 操作列渲染两枚可用按钮。 */
const versionFixture = {
  id: 'ver-1',
  deploymentId: 'dep-1',
  version: '1.1.0',
  commit: 'abcdef1234567890',
  status: 'released',
  deployedAt: '2026-09-05T08:00:00Z',
  createdAt: '2026-09-05T08:00:00Z',
  executorAddress: '10.0.0.1:3001',
  deployCount: 1,
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/applications/app-1']}>
      <Routes>
        <Route path="/applications/:id" element={<ApplicationDetailPage />} />
        <Route path="/applications" element={<div>app-list-mock</div>} />
        <Route path="/tasks/new" element={<div>task-form-mock</div>} />
        <Route path="/tasks/:id" element={<div>task-detail-mock</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

/** 打开「关联任务」Tab（antd Tabs 懒挂载，点击后才渲染 TasksTab）。 */
async function openTasksTab() {
  await screen.findAllByText('demo-app');
  fireEvent.click(screen.getByText('关联任务'));
}

/** 打开「版本历史」Tab（antd Tabs 懒挂载，点击后才渲染 VersionHistoryTab）。 */
async function openVersionsTab() {
  await screen.findAllByText('demo-app');
  fireEvent.click(screen.getByText('版本历史'));
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  mockedApps.get.mockResolvedValue(appFixture);
  mockedTasks.list.mockResolvedValue({ items: [taskFixture], total: 1, page: 1, pageSize: 20 });
  mockedApps.getVersionHistory.mockResolvedValue([] as never);
  mockedApps.getReleases.mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20 } as never);
  mockedApps.getDeploymentEvents.mockResolvedValue({ data: [], total: 0, page: 1 } as never);
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
});

describe('ApplicationDetailPage 关联任务 · 移动端卡片（≤768px）', () => {
  it('渲染 app-detail-tasks-mobile-list、不渲染 .ant-table，任务名 Link/状态/触发/运行时可见', async () => {
    setViewportMobile(true);
    renderPage();
    await openTasksTab();

    const list = await screen.findByTestId('app-detail-tasks-mobile-list');
    // 反证：旧代码（无 isMobile 分支）在 390/768 仍渲染桌面 Table，且无此容器。
    expect(document.querySelector('.ant-table')).toBeNull();

    // 任务名列 render：react-router Link（真实 href，可点）。
    const nameLink = within(list).getByRole('link', { name: 'demo 任务' });
    expect(nameLink.getAttribute('href')).toBe('/tasks/task-1');

    // 状态列 render：active → 「运行中」Badge。
    expect(within(list).getByText('运行中')).toBeTruthy();
    // 触发列 render：cron → 「Cron」Tag。
    expect(within(list).getByText('Cron')).toBeTruthy();
    // 运行时列 render：python → 「Python」Tag。
    expect(within(list).getByText('Python')).toBeTruthy();
  });

  it('移动分页复用页面 fetchTasks（pageSize=20，翻页发第 2 页请求）', async () => {
    setViewportMobile(true);
    mockedTasks.list.mockResolvedValue({ items: [taskFixture], total: 21, page: 1, pageSize: 20 });
    renderPage();
    await openTasksTab();

    const list = await screen.findByTestId('app-detail-tasks-mobile-list');
    const page2 = list.querySelector('.ant-pagination-item-2') as HTMLElement;
    expect(page2).toBeTruthy();
    fireEvent.click(page2.querySelector('a') ?? page2);

    await waitFor(() => {
      expect(mockedTasks.list).toHaveBeenCalledWith(
        expect.objectContaining({ applicationId: 'app-1', page: 2, pageSize: 20 }),
        expect.any(AbortSignal),
      );
    });
  });

  it('桌面断点（>768px）仍渲染桌面 Table，不渲染移动列表', async () => {
    setViewportMobile(false);
    renderPage();
    await openTasksTab();

    expect(await screen.findByText('demo 任务')).toBeTruthy();
    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(screen.queryByTestId('app-detail-tasks-mobile-list')).toBeNull();
  });

  it('移动端读取失败保持错误态（StateError，不退化成空态/空卡片）', async () => {
    setViewportMobile(true);
    mockedTasks.list.mockRejectedValue({ response: { status: 500 } });
    renderPage();
    await openTasksTab();

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.queryByTestId('app-detail-tasks-mobile-list')).toBeNull();
  });

  it('移动版本追溯：部署事件渲染卡片列表（只读，不复制枚举映射）', async () => {
    setViewportMobile(true);
    mockedApps.getDeploymentEvents.mockResolvedValue({ data: [eventFixture], total: 1, page: 1, pageSize: 20 } as never);
    renderPage();
    await screen.findAllByText('demo-app');
    fireEvent.click(screen.getByText('版本追溯'));
    const list = await screen.findByTestId('deployment-events-mobile-list');
    expect(within(list).getByText('1.2.0')).toBeTruthy();
    expect(within(list).getByText('root')).toBeTruthy();
  });

  it('移动版本历史：渲染卡片列表、版本 Tab 下无 .ant-table，版本/状态/操作按钮可见', async () => {
    setViewportMobile(true);
    mockedApps.getVersionHistory.mockResolvedValue([versionFixture] as never);
    renderPage();
    await openVersionsTab();

    const list = await screen.findByTestId('app-detail-versions-mobile-list');
    // 反证：旧代码（无 isMobile 分支）在版本 Tab 下仍渲染桌面 Table（scroll.x=880），
    // 且不存在 app-detail-versions-mobile-list —— 第一条断言即失败，.ant-table 也会存在。
    expect(document.querySelector('.ant-table')).toBeNull();

    // 版本列 render：1.1.0 版本 Tag（等待数据落地，避免命中加载骨架）。
    expect(await within(list).findByText('1.1.0')).toBeTruthy();
    // 状态列 render：released → 「已发布」Tag（releaseStatusLabel）。
    expect(within(list).getByText('已发布')).toBeTruthy();
    // 操作列 render：设为当前版本 / 下发到设备 两枚按钮（非当前版本行）。
    expect(within(list).getByRole('button', { name: '设为当前版本' })).toBeTruthy();
    expect(within(list).getByRole('button', { name: '下发到设备' })).toBeTruthy();
  });

  it('移动版本历史分页：21 条按 20 条切片，Page 2 可见第 21 个', async () => {
    setViewportMobile(true);
    const many = Array.from({ length: 21 }, (_, i) => ({
      ...versionFixture,
      id: `ver-${i}`,
      version: `1.${i}.0`,
    }));
    mockedApps.getVersionHistory.mockResolvedValue(many as never);
    renderPage();
    await openVersionsTab();
    const list = await screen.findByTestId('app-detail-versions-mobile-list');
    expect(within(list).getByText('1.0.0')).toBeTruthy();
    expect(within(list).queryByText('1.20.0')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(await screen.findByText('1.20.0')).toBeTruthy();
  });

  it('移动版本追溯：版本表渲染卡片列表（复用 releases columns）', async () => {
    setViewportMobile(true);
    mockedApps.getReleases.mockResolvedValue({
      data: [{
        id: 'rel-1',
        version: '1.1.0',
        gitCommit: 'abcdef1234567890',
        deploymentStatus: 'deployed',
        triggerType: 'manual',
        executorAddress: '10.0.0.1:3001',
        deployedAt: '2026-09-07T08:00:00Z',
        createdAt: '2026-09-07T08:00:00Z',
        devices: [],
        operator: 'root',
        synthetic: false,
        deploymentCount: 1,
        status: 'released',
        sourceDeploymentId: 'dep-1',
      }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);
    renderPage();
    await screen.findAllByText('demo-app');
    fireEvent.click(screen.getByText('版本追溯'));
    const list = await screen.findByTestId('releases-mobile-list');
    expect(within(list).getByText('1.1.0')).toBeTruthy();
    expect(within(list).getByText('root')).toBeTruthy();
  });
});
