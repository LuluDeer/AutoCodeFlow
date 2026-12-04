/**
 * 运行时审计（web-runtime-round2 之后的新一轮）：ApplicationListPage 的
 * `fetchApps` **没有**「谁是最新一发」的判据。
 *
 * ## 缺陷现场（真实用户路径）
 *
 * 页头项目切换器（MainLayout，`?project=` 写 URL）每切一次项目就触发
 * `useEffect → fetchApps(backendProjectId)`。切换是**并发**的：切到项目 B 时
 * 项目 A 的请求可能还在飞。`fetchApps` 落地后无条件 `setRawApps(rows)`，
 * 于是 A 的慢响应晚到会把 B 的列表覆盖回 A 的行 —— 页头项目选择器显示 B、
 * 表格里却是 A 的应用。
 *
 * 这不是理论推演：同仓 `AppDeploymentPage`（W7）、`ApplicationDetailPage`
 * （NETOPT-7④）、`AgentSessionsPage`（RACE-POLL）、`SopsPage`（SOPS-RACE-01）
 * 都已用序号守卫修过**同形**缺陷；`utils/raceGuard.ts` 就是为此抽出的公共判据。
 * 本页是唯一还缺这道守卫的列表页。
 *
 * ## 为什么这条测试是确定性的
 *
 * 用两个受控 deferred 精确编排到达顺序：A 先发（挂起）→ 切到 B（B 立即返回
 * 并渲染）→ 再放行 A。旧响应「晚到」是**被测试构造出来的**，不依赖网络抖动。
 *
 * 反证口径：去掉 `fetchApps` 里的 `if (!guard.isLatest(seq)) return;`，
 * 本用例必须红（A 的行重新出现、B 的行消失）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, useSearchParams } from 'react-router-dom';
import ApplicationListPage from '../pages/ApplicationListPage';
import { applicationsApi, deploymentsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  applicationsApi: {
    list: vi.fn(),
    listWithTruncation: vi.fn(),
    delete: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    upload: vi.fn(),
  },
  deploymentsApi: { list: vi.fn(), stats: vi.fn(), deploy: vi.fn() },
  mutexGroupsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), picker: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API（对齐既有页面测试先例）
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

/** 两个合法 UUID（useProjectFilter 只认 UUID / 'default' / 'all'）。 */
const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';

const appRow = (id: string, name: string) => ({
  id,
  name,
  runtime: 'python',
  version: '1.0.0',
  status: 'active',
}) as never;

/** 页头项目切换器的替身：真实入口是 MainLayout 的 Select，写的是同一个 URL 键。 */
function ProjectSwitchProbe() {
  const [, setSearchParams] = useSearchParams();
  return (
    <button
      type="button"
      data-testid="switch-to-b"
      onClick={() => {
        setSearchParams((prev) => {
          const next = new URLSearchParams(prev);
          next.set('project', PROJECT_B);
          return next;
        }, { replace: true });
      }}
    >
      switch-b
    </button>
  );
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/applications?project=${PROJECT_A}`]}>
      <ProjectSwitchProbe />
      <ApplicationListPage />
    </MemoryRouter>,
  );
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

/** 从 axios 风格入参里取 projectId（listWithTruncation(signal, params)）。 */
function projectOf(params: unknown): string | undefined {
  return (params as { projectId?: string } | undefined)?.projectId;
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } as never });
  vi.mocked(deploymentsApi.stats).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.list).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.picker)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, truncated: false, limit: 2000 } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ApplicationListPage 项目切换竞态', () => {
  it('切到项目 B 后，项目 A 的迟到响应不得把列表覆盖回 A 的行', async () => {
    const slowA = defer<{ rows: unknown[]; truncated: boolean; limit: number }>();
    vi.mocked(applicationsApi.listWithTruncation).mockReset().mockImplementation((async (
      _signal: AbortSignal | undefined,
      params: unknown,
    ) => {
      if (projectOf(params) === PROJECT_A) return slowA.promise;
      return { rows: [appRow('app-b', 'bravo-app')], truncated: false, limit: 500 };
    }) as never);

    renderPage();

    // A 的请求已发出并挂起；此时页面还没有任何行。
    await waitFor(() => expect(applicationsApi.listWithTruncation).toHaveBeenCalledTimes(1));
    expect(projectOf(vi.mocked(applicationsApi.listWithTruncation).mock.calls[0][1])).toBe(PROJECT_A);

    // 用户切到项目 B：B 立即返回并渲染。
    fireEvent.click(screen.getByTestId('switch-to-b'));
    await waitFor(() => expect(screen.getByText('bravo-app')).toBeTruthy());
    expect(applicationsApi.listWithTruncation).toHaveBeenCalledTimes(2);

    // A 的慢响应此刻才到 —— 它属于**上一个**项目，必须被丢弃。
    await act(async () => {
      slowA.resolve({ rows: [appRow('app-a', 'alpha-app')], truncated: false, limit: 500 });
      await slowA.promise;
    });

    expect(screen.queryByText('alpha-app')).toBeNull();
    expect(screen.getByText('bravo-app')).toBeTruthy();
  });
});
