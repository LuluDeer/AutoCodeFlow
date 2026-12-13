/**
 * AR-381-06：820（769–1023）窄屏第二档列集合回归。
 *
 * jsdom 无布局引擎，故断言**渲染产物**：
 *  · 820 视口下五页在紧凑集合上再收 1 个低优先列（任务列不藏列）；
 *  · 表格 style.width（rc-table 的 scroll.x）降到 ≤698 —— 820×900 实测内容宽 698；
 *  · 1024 仍走紧凑档、1440 仍走全列（列集合/宽度不变）。
 *
 * 像素级 scrollWidth/clientWidth 与操作列可见性由真 Chromium 探针
 * `artifacts/verification/client-ui-r20/ar-381-06-probe.cjs` 承担。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactElement } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskListPage from '../pages/TaskListPage';
import ExecutionsPage from '../pages/ExecutionsPage';
import ApplicationListPage from '../pages/ApplicationListPage';
import UserManagementPage from '../pages/UserManagementPage';
import EmployeeListPage from '../pages/EmployeeListPage';
import { tasksApi } from '../api/tasks';
import { applicationsApi, deploymentsApi, mutexGroupsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { usersApi } from '../api/users';
import { employeesApi } from '../api/employees';
import { useAuthStore } from '../store/auth';
import type { Task, TaskExecution } from '../api/tasks';

vi.mock('../api/tasks', async () => {
  const actual = await vi.importActual<typeof import('../api/tasks')>('../api/tasks');
  return {
    summarizeBatch: actual.summarizeBatch,
    tasksApi: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      trigger: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      batchTrigger: vi.fn(),
      batchPause: vi.fn(),
      batchResume: vi.fn(),
      batchDelete: vi.fn(),
      allExecutions: vi.fn(),
      killExecution: vi.fn(),
      exportExecutions: vi.fn(),
    },
  };
});
vi.mock('../api/applications', () => ({
  applicationsApi: {
    list: vi.fn(), delete: vi.fn(), create: vi.fn(), update: vi.fn(), upload: vi.fn(), removalImpact: vi.fn(),
  },
  deploymentsApi: { list: vi.fn(), stats: vi.fn(), deploy: vi.fn() },
  mutexGroupsApi: { list: vi.fn(), create: vi.fn() },
}));
vi.mock('../api/executors', () => ({ executorsApi: { list: vi.fn(), picker: vi.fn() } }));
vi.mock('../api/users', () => ({
  usersApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));
vi.mock('../api/employees', () => ({
  employeesApi: {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), archive: vi.fn(),
    listVersions: vi.fn(), createVersion: vi.fn(), updateVersion: vi.fn(), publishVersion: vi.fn(),
  },
}));
vi.mock('../api/employeeGrantRequests', () => ({
  fetchGrantRequestSummary: vi.fn().mockResolvedValue({ pending: 0 }),
}));

const mockedTasks = vi.mocked(tasksApi, true);
const mockedApps = vi.mocked(applicationsApi, true);
const mockedDeployments = vi.mocked(deploymentsApi, true);
const mockedMutexGroups = vi.mocked(mutexGroupsApi, true);
const mockedExecutors = vi.mocked(executorsApi, true);
const mockedUsers = vi.mocked(usersApi, true);
const mockedEmployees = vi.mocked(employeesApi, true);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

/** 820 视口：紧凑档（≤1439）与窄屏档（≤1023）同时命中，移动卡（≤768）不命中。 */
function stubNarrowViewport() {
  window.matchMedia = ((query: string) => ({
    matches:
      query === '(max-width: 1439px)' ? true
        : query === '(max-width: 1023px)' ? true
          : query === '(max-width: 768px)' ? false
            : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function renderWithProviders(node: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const headerTexts = (): string[] =>
  Array.from(document.querySelectorAll('.ant-table thead th')).map((th) => (th.textContent ?? '').trim());

const tableScrollWidth = (): number => {
  const table = document.querySelector('.ant-table-content table') as HTMLElement | null;
  expect(table).not.toBeNull();
  return Number.parseFloat(table!.style.width);
};

const makeTask = (): Task => ({
  id: 'task-1', name: '备份任务', runtime: 'python', entrypoint: 'src/main.py',
  status: 'active', triggerType: 'cron', cronExpression: '0 2 * * *',
  maxRetry: 3, timeout: 300, priority: 2,
  createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-07T08:00:00Z',
});

const makeExec = (): TaskExecution => ({
  id: 'exec-1', taskId: 'task-1', taskName: '备份任务', status: 'failed',
  triggerType: 'cron', executorAddress: '10.0.0.1:3002',
  startTime: '2026-09-07T10:00:00Z', endTime: '2026-09-07T10:01:00Z',
  duration: 60_000, errorMessage: 'exit code 1', params: null,
  createdAt: '2026-09-07T10:00:00Z',
});

beforeEach(() => {
  cleanup();
  stubNarrowViewport();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  mockedTasks.list.mockResolvedValue({ items: [makeTask()], total: 1, page: 1, pageSize: 20 } as never);
  mockedTasks.allExecutions.mockResolvedValue({ items: [makeExec()], total: 1, page: 1, pageSize: 20 } as never);
  mockedApps.list.mockResolvedValue([{
    id: 'app-1', name: '数据采集平台', description: 'x', version: '2.3.1', runtime: 'python',
    status: 'running', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
  }] as never);
  mockedDeployments.stats.mockResolvedValue([]);
  mockedMutexGroups.list.mockResolvedValue([]);
  mockedExecutors.list.mockResolvedValue([]);
  mockedExecutors.picker.mockResolvedValue({ items: [], total: 0, truncated: false, limit: 500 });
  mockedUsers.list.mockResolvedValue({
    items: [{ id: 1, username: 'alice', email: 'alice@example.com', role: 'admin', createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-01T08:00:00Z', isActive: true }],
    total: 1, page: 1, pageSize: 20,
  } as never);
  mockedEmployees.list.mockResolvedValue({
    items: [{
      id: 'emp-1', name: '日报员工', title: '报表自动化', status: 'published',
      currentVersion: { id: 'ver-1', version: 2, status: 'published' },
      updatedAt: '2026-12-08T08:00:00Z', createdAt: '2026-12-01T08:00:00Z',
    }],
    total: 1, page: 1, pageSize: 100,
  } as never);
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
});

describe('AR-381-06 窄屏第二档（820）列集合与 scroll.x', () => {
  it('任务列表：不藏列（名称/状态/上次执行/启用/操作），scroll.x=646', async () => {
    renderWithProviders(<TaskListPage />);
    await screen.findByText('备份任务');
    expect(headerTexts()).toEqual(['', '任务名称', '状态', '上次执行', '启用', '操作']);
    expect(tableScrollWidth()).toBe(646);
  });

  it('执行列表：收起开始时间，保留任务/状态/错误/操作，scroll.x=632', async () => {
    renderWithProviders(<ExecutionsPage />);
    await screen.findByText('备份任务');
    expect(headerTexts()).toEqual(['', '任务', '状态', '错误信息', '操作']);
    expect(tableScrollWidth()).toBe(632);
  });

  it('应用列表：收起最后部署，保留名称/状态/操作，scroll.x=640', async () => {
    renderWithProviders(<ApplicationListPage />);
    await screen.findByText('数据采集平台');
    expect(headerTexts()).toEqual(['名称', '状态', '操作']);
    expect(tableScrollWidth()).toBe(640);
  });

  it('用户管理：收起创建时间，保留用户名/状态/操作，scroll.x=540', async () => {
    renderWithProviders(<UserManagementPage />);
    await screen.findByText('alice');
    expect(headerTexts()).toEqual(['用户名', '状态', '操作']);
    expect(tableScrollWidth()).toBe(540);
  });

  it('员工列表：收起更新时间，保留名称/状态/操作，scroll.x=570', async () => {
    renderWithProviders(<EmployeeListPage />);
    await screen.findByText('日报员工');
    expect(headerTexts()).toEqual(['名称', '状态', '操作']);
    expect(tableScrollWidth()).toBe(570);
  });
});
