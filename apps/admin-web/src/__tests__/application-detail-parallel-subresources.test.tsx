// @vitest-environment jsdom
/**
 * R6（web-runtime round2 审计 §R6，2026-12-01）：应用详情页首屏 2 级串行瀑布。
 *
 * 缺陷：子域四读（任务 / 版本历史 / 部署事件 / 发布追溯）的 effect 依赖主实体
 * `app`（`app.id`），而整棵 Tab 子树要等 `fetchApp` 回包才挂载 ⇒ 首屏多 1 个
 * 串行 RTT（公网 +100–200ms）。
 *
 * 修法（本 spec 钉的行为）：四个读是页面级 hook，依赖路由 `id`（`useParams`，
 * 首帧就在 URL 里）⇒ 与主实体**同刻并发**；主实体回来只做渲染/权限判断。
 *
 * 覆盖：
 *  a) 首帧并行：主实体 promise 悬而未决（骨架屏仍在）时，四路子域请求均已发出；
 *  b) 主实体 404：子域结果不渲染、无未捕获 rejection（含作废后的迟到失败）；
 *  c) id 变化：旧请求被取消（任务读）／旧响应被序号丢弃（发布追溯）；
 *  d) 反证（源码守卫）：四个读的入参必须是路由 id，且不得再出现 `app.id` 形态的
 *     子域读——把任一 effect 依赖改回 `app` 时，a) 与 d) 立即变红。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate, useLocation } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ApplicationDetailPage from '../pages/ApplicationDetailPage';
import { applicationsApi, type Application } from '../api/applications';
import { tasksApi } from '../api/tasks';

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
vi.mock('../api/tasks', () => ({ tasksApi: { list: vi.fn() } }));
vi.mock('../api/ai', () => ({ aiApi: { analyzeApp: vi.fn() } }));
// 部署实例 Tab 是整页子组件（自带请求链），整体替换避免噪音（对齐 application-detail.test 先例）
vi.mock('../pages/AppDeploymentPage', () => ({
  default: () => <div data-testid="app-deployment-mock">deployments-mock</div>,
}));

const mockedApps = vi.mocked(applicationsApi, true);
const mockedTasks = vi.mocked(tasksApi, true);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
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
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const appFixture = (id: string, name: string): Application => ({
  id,
  name,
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
} as Application);

/** 程序化导航探针（等价「两个应用详情间导航」，同路由 :id 组件不重挂） */
let navigateTo: (to: string) => void = () => {};
function NavProbe() {
  const nav = useNavigate();
  const loc = useLocation();
  navigateTo = nav;
  return <span data-testid="loc-probe">{loc.pathname + loc.search}</span>;
}

function renderPage(entry = '/applications/app-1') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <NavProbe />
      <Routes>
        <Route path="/applications/:id" element={<ApplicationDetailPage />} />
        <Route path="/applications" element={<div>app-list-mock</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  // 缺省：主实体回包 + 四路子域读返回空集（各用例按需覆盖）
  mockedApps.get.mockResolvedValue(appFixture('app-1', 'demo-app'));
  mockedTasks.list.mockResolvedValue({ items: [], total: 0 } as never);
  mockedApps.getVersionHistory.mockResolvedValue([] as never);
  mockedApps.getReleases.mockResolvedValue({ data: [], total: 0, page: 1 } as never);
  mockedApps.getDeploymentEvents.mockResolvedValue({ data: [], total: 0, page: 1 } as never);
});

afterEach(() => {
  cleanup();
});

describe('R6-a：首帧并行（子域读不等主实体）', () => {
  it('主实体 promise 未 resolve 时，任务/版本/发布/事件四路请求已发出', async () => {
    const log: string[] = [];
    let mainResolved = false;
    let resolveApp!: (v: Application) => void;

    mockedApps.get.mockImplementation(() => {
      log.push('get:app-1');
      return new Promise<Application>((res) => {
        resolveApp = (v) => { mainResolved = true; res(v); };
      });
    });
    mockedTasks.list.mockImplementation(async (params) => {
      log.push(`tasks:${params?.applicationId}`);
      return { items: [], total: 0 } as never;
    });
    mockedApps.getVersionHistory.mockImplementation(async (id: string) => {
      log.push(`versions:${id}`);
      return [] as never;
    });
    mockedApps.getReleases.mockImplementation(async (id: string) => {
      log.push(`releases:${id}`);
      return { data: [], total: 0, page: 1 } as never;
    });
    mockedApps.getDeploymentEvents.mockImplementation(async (id: string) => {
      log.push(`events:${id}`);
      return { data: [], total: 0, page: 1 } as never;
    });

    renderPage();

    // 四路子域请求全部落地
    await waitFor(() => {
      expect(log).toEqual(expect.arrayContaining(['versions:app-1', 'releases:app-1', 'events:app-1', 'tasks:app-1']));
    });

    // 时序证据：此刻主实体仍未回包（骨架屏在位）——子域读没有等它
    expect(mainResolved).toBe(false);
    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    // 主实体请求也已发出（同一帧），且只发了一次
    expect(log.filter((x) => x === 'get:app-1')).toHaveLength(1);

    // 数据形状不变：全部分页/全量读仍按原签名调用
    expect(mockedApps.get).toHaveBeenCalledWith('app-1');
    expect(mockedApps.getVersionHistory).toHaveBeenCalledWith('app-1');
    expect(mockedApps.getReleases).toHaveBeenCalledWith('app-1', 1, 20);
    expect(mockedApps.getDeploymentEvents).toHaveBeenCalledWith('app-1', 1, 20, undefined);
    expect(mockedTasks.list).toHaveBeenCalledWith(
      expect.objectContaining({ applicationId: 'app-1', page: 1, pageSize: 20 }),
      expect.any(AbortSignal),
    );

    // 主实体回包后正常渲染（子域结果不重复请求）
    await act(async () => { resolveApp(appFixture('app-1', 'demo-app')); });
    expect((await screen.findAllByText('demo-app')).length).toBeGreaterThanOrEqual(1);
    expect(mockedApps.getVersionHistory).toHaveBeenCalledTimes(1);
    expect(mockedApps.getReleases).toHaveBeenCalledTimes(1);
    expect(mockedApps.getDeploymentEvents).toHaveBeenCalledTimes(1);
    expect(mockedTasks.list).toHaveBeenCalledTimes(1);
  }, 20_000);
});

describe('R6-b：主实体 404 ⇒ 子域结果丢弃且无未捕获 rejection', () => {
  it('404 后迟到（成功或失败）的子域响应都不渲染、不冒 unhandledRejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => { unhandled.push(e); };
    process.on('unhandledRejection', onUnhandled);

    try {
      let resolveVersions!: (v: unknown) => void;
      let rejectEvents!: (e: unknown) => void;

      mockedApps.get.mockRejectedValue({ response: { status: 404 } });
      mockedApps.getVersionHistory.mockImplementation(
        () => new Promise((res) => { resolveVersions = res; }) as never,
      );
      mockedApps.getDeploymentEvents.mockImplementation(
        () => new Promise((_res, rej) => { rejectEvents = rej; }) as never,
      );
      mockedApps.getReleases.mockResolvedValue({
        data: [{ id: 'r-sentinel', version: '8.8.8-r6-sentinel' }],
        total: 1,
        page: 1,
      } as never);

      renderPage('/applications/app-1?tab=releases');

      // 404 ⇒ 导航回列表
      await waitFor(() => expect(screen.getByText('app-list-mock')).toBeTruthy());

      // 子域读已发出的请求在 404 之后才回包：成功的一路带哨兵数据，失败的一路 reject
      await act(async () => {
        resolveVersions([{ id: 'v-sentinel', version: '9.9.9-r6-sentinel', status: 'released' }]);
        rejectEvents({ response: { status: 500 } });
      });
      await act(async () => { await Promise.resolve(); });

      // 结果丢弃：哨兵数据没有进入渲染树（页面已离开，且旧响应按序号作废）
      expect(screen.queryByText('9.9.9-r6-sentinel')).toBeNull();
      expect(screen.queryByText('8.8.8-r6-sentinel')).toBeNull();
      // 无未捕获 rejection（被 abort/序号守卫的 catch 吃掉）
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  }, 20_000);
});

describe('R6-c：id 变化 ⇒ 旧请求取消 / 旧结果丢弃', () => {
  it('任务读：旧 id 的请求被 abort，迟到的旧结果不写入', async () => {
    let resolveOldTasks!: (v: unknown) => void;
    mockedApps.get.mockImplementation(async (id: string) => appFixture(id, id === 'app-1' ? 'demo-app-a' : 'other-app-b'));
    mockedTasks.list.mockImplementation((params) => {
      if (params?.applicationId === 'app-1') {
        return new Promise((res) => { resolveOldTasks = res; }) as never;
      }
      return Promise.resolve({
        items: [{ id: 't2', name: 'app2-task', status: 'active', triggerType: 'cron', runtime: 'python' }],
        total: 1,
      }) as never;
    });

    renderPage();
    await waitFor(() => expect(mockedTasks.list).toHaveBeenCalledTimes(1));
    const oldSignal = mockedTasks.list.mock.calls[0][1] as AbortSignal;

    await act(async () => { navigateTo('/applications/app-2'); });
    await waitFor(() => expect(mockedTasks.list).toHaveBeenCalledTimes(2));

    // 取消语义：旧 id 的请求被 abort（不是"发完不管"）
    expect(oldSignal.aborted).toBe(true);

    await act(async () => {
      resolveOldTasks({
        items: [{ id: 't1', name: 'app1-task', status: 'active', triggerType: 'cron', runtime: 'python' }],
        total: 1,
      });
    });

    // 打开「关联任务」Tab：只看到新 id 的任务
    await act(async () => {
      fireEvent.click(screen.getByText('关联任务'));
    });
    await waitFor(() => expect(screen.queryByText(/app2-task/)).toBeTruthy());
    expect(screen.queryByText(/app1-task/)).toBeNull();
  }, 20_000);

  it('发布追溯：旧 id 的响应晚到（序号过期）不覆盖新 id 的表格', async () => {
    let resolveOldReleases!: (v: unknown) => void;
    mockedApps.get.mockImplementation(async (id: string) => appFixture(id, id === 'app-1' ? 'demo-app-a' : 'other-app-b'));
    mockedApps.getReleases.mockImplementation((id: string) => {
      if (id === 'app-1') {
        return new Promise((res) => { resolveOldReleases = res; }) as never;
      }
      return Promise.resolve({
        data: [{ id: 'r-new', version: '2.0.0-new', deploymentCount: 1 }],
        total: 1,
        page: 1,
      }) as never;
    });

    renderPage('/applications/app-1?tab=releases');
    await waitFor(() => expect(mockedApps.getReleases).toHaveBeenCalledTimes(1));

    await act(async () => { navigateTo('/applications/app-2?tab=releases'); });
    await waitFor(() => expect(mockedApps.getReleases).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('2.0.0-new')).toBeTruthy());

    // 旧响应晚到：必须被序号守卫丢弃
    await act(async () => {
      resolveOldReleases({ data: [{ id: 'r-old', version: '1.0.0-old-r6', deploymentCount: 1 }], total: 1, page: 1 });
    });

    expect(screen.queryByText('1.0.0-old-r6')).toBeNull();
    expect(screen.queryByText('2.0.0-new')).toBeTruthy();
  }, 20_000);
});

describe('R6-d：源码守卫（依赖必须是路由 id，不是主实体）', () => {
  const SRC = join(__dirname, '..');
  const stripComments = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const APP = stripComments(readFileSync(join(SRC, 'pages/ApplicationDetailPage.tsx'), 'utf-8'));

  it('四个子域读都以路由 id 入参', () => {
    expect(APP).toMatch(/useApplicationTasks\(id,/);
    expect(APP).toMatch(/useVersionHistory\(id,/);
    expect(APP).toMatch(/useReleases\(id,/);
    expect(APP).toMatch(/useDeploymentEvents\(id,/);
  });

  it('反证：子域读不得再以主实体（app / app.id）为依赖或请求参数', () => {
    expect(APP).not.toMatch(/getVersionHistory\(app\./);
    expect(APP).not.toMatch(/getReleases\(app\./);
    expect(APP).not.toMatch(/getDeploymentEvents\(app\./);
    expect(APP).not.toMatch(/applicationId:\s*app\.id/);
    expect(APP).not.toMatch(/\[app\.id/);
  });
});
