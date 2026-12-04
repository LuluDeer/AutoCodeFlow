/**
 * task-42 / Round10-A：部署页页头「运行中」徽标不得把当前页当全量。
 *
 * 缺陷（原实现）：`deployments` 只是当前页 20 行，徽标却用
 * `deployments.filter(running).length / deployments.length` 渲染成「X 运行中 / Y 共计」，
 * 25 条部署时页头显示「7 运行中 / 20 共计」——分子是子集、分母是页长，两个数字都在撒谎。
 *
 * 修法（见 DeploymentCountBadge）：运行数显式标注「本页」，分母改用列表接口返回的
 * 服务端 total（同一个筛选/可见范围下的全量行数，与分页器同源）。
 *
 * 反证：把徽标改回 `deployments.filter(...).length` + `deployments.length` ⇒ 本文件红
 * （旧文案既没有「本页」范围词，分母 20 也与服务端 total 25 不一致）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, screen, fireEvent } from '@testing-library/react';
import AppDeploymentPage from '../pages/AppDeploymentPage';
import { deploymentsApi, applicationsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  deploymentsApi: { list: vi.fn(), deploy: vi.fn(), stop: vi.fn(), upgrade: vi.fn(), cancel: vi.fn(), remove: vi.fn() },
  applicationsApi: { upgradeAll: vi.fn() },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), picker: vi.fn() },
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

const row = (id: string, status: string) => ({
  id,
  applicationId: 'app-1',
  executorId: `exec-${id}`,
  executorAddress: '10.0.0.9',
  status,
  runMode: 'daemon',
  createdAt: '2026-09-20T09:00:00Z',
  updatedAt: '2026-09-21T09:00:00Z',
});

// 分页 20 + 5：运行中的行分布在两页（第 1 页 7 条、第 2 页 3 条）。
const page1 = [
  ...Array.from({ length: 7 }, (_, i) => row(`p1-run-${i}`, 'running')),
  ...Array.from({ length: 13 }, (_, i) => row(`p1-stop-${i}`, 'stopped')),
];
const page2 = [
  ...Array.from({ length: 3 }, (_, i) => row(`p2-run-${i}`, 'running')),
  ...Array.from({ length: 2 }, (_, i) => row(`p2-stop-${i}`, 'stopped')),
];

const badgeText = () => screen.getByTestId('deployment-count-badge').textContent ?? '';

describe('task-42-A 部署页头计数口径', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    vi.mocked(executorsApi.picker).mockReset().mockResolvedValue({ items: [], total: 0, truncated: false, limit: 2000 } as never);
    vi.mocked(deploymentsApi.list)
      .mockReset()
      .mockImplementation(((_appId: string, page = 1) =>
        Promise.resolve(page === 1 ? { data: page1, total: 25 } : { data: page2, total: 25 })) as never);
    vi.mocked(applicationsApi.upgradeAll).mockReset();
  });

  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('25 条部署跨两页：页头只报「本页」运行数，分母是服务端 total（不是页长 20）', async () => {
    render(<AppDeploymentPage applicationId="app-1" />);

    await waitFor(() => expect(screen.getByTestId('deployment-count-badge')).toBeTruthy());
    // 第 1 页 20 行里 7 条 running；全量 25 条。
    expect(badgeText()).toMatch(/本页 7 运行中|7 running on this page/);
    expect(badgeText()).toContain('25');
    expect(badgeText()).not.toContain('20'); // 页长不得再冒充「共计」

    // 翻到第 2 页（5 行、3 条 running）：徽标仍是「本页」口径，且总数不变。
    const page2Btn = screen.getByTitle('2');
    fireEvent.click((page2Btn.querySelector('a, button') ?? page2Btn) as HTMLElement);
    await waitFor(() => expect(deploymentsApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(badgeText()).toMatch(/本页 3 运行中|3 running on this page/));
    expect(badgeText()).toContain('25');
  });

  it('单页数据（total 20）同样标注「本页」，不冒充全量', async () => {
    vi.mocked(deploymentsApi.list).mockResolvedValue({ data: page1, total: page1.length } as never);
    render(<AppDeploymentPage applicationId="app-1" />);

    await waitFor(() => expect(screen.getByTestId('deployment-count-badge')).toBeTruthy());
    expect(badgeText()).toMatch(/本页 7 运行中|7 running on this page/);
    expect(badgeText()).toContain('20');
  });
});
