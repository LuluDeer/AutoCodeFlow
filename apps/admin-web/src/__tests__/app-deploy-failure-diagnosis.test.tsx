/**
 * 部署失败诊断提示与直达链接（UX 缺口：失败行只有折叠的 statusMessage，
 * 既没有常见失败原因的可操作提示，也没有跳执行器详情/诊断的入口）。
 *
 * 覆盖：
 *  - deploymentFailureHint 对 5 类典型后端文案的识别 + 未知/空文案回退 generic；
 *  - failed 行渲染提示与 /executors/:id 链接（保留 DeployStatusMessage 展开/复制）；
 *  - SSRF 文案提示 EXECUTOR_ALLOW_PRIVATE_NETWORK 且不给会 403 的链接；
 *  - ADMIN egress 文案额外给 /executor-network-policies，非 ADMIN 不给；
 *  - 非 failed 行完全不显示诊断提示与链接。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AppDeploymentPage from '../pages/AppDeploymentPage';
import { deploymentFailureHint } from '../pages/app-deployments/deploymentFailureHint';
import { deploymentsApi, applicationsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';
import zh from '../locales/zh';
import en from '../locales/en';

vi.mock('../api/applications', () => ({
  applicationsApi: { list: vi.fn(), upgradeAll: vi.fn() },
  deploymentsApi: {
    list: vi.fn(),
    stats: vi.fn(),
    deploy: vi.fn(),
    apply: vi.fn(),
    stop: vi.fn(),
    upgrade: vi.fn(),
    remove: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    cancel: vi.fn(),
  },
  mutexGroupsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), picker: vi.fn(), mine: vi.fn() },
}));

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

const dep = (overrides: Record<string, unknown> = {}) => ({
  id: 'dep-1',
  applicationId: 'app-1',
  executorId: 'exec-1',
  executorAddress: '10.0.0.1:3001',
  status: 'failed',
  runMode: 'daemon',
  statusMessage: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

const mockList = (rows: ReturnType<typeof dep>[]) => {
  vi.mocked(deploymentsApi.list).mockReset().mockResolvedValue({ data: rows, total: rows.length } as never);
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <AppDeploymentPage applicationId="app-1" />
    </MemoryRouter>,
  );

const linkTo = (href: string) =>
  [...document.querySelectorAll('a')].find((a) => a.getAttribute('href') === href) ?? null;

beforeEach(() => {
  vi.mocked(executorsApi.picker).mockReset().mockResolvedValue({
    items: [{ id: 'exec-1', appName: 'my-box', address: '10.0.0.1:3001', status: 'online' }],
    total: 1,
    truncated: false,
    limit: 2000,
  } as never);
  vi.mocked(executorsApi.mine).mockReset().mockResolvedValue([] as never);
  vi.mocked(applicationsApi.upgradeAll).mockReset().mockResolvedValue({ ok: true } as never);
  useAuthStore.setState({ user: { id: 3, username: 'dev', role: 'user' } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('deploymentFailureHint 分类', () => {
  it('识别 5 类典型后端文案（中英文与大小写兼容）', () => {
    const cases: Array<[string, string]> = [
      ['SSRF_HOST_DENIED_PINNED: URL host 10.0.0.1 在拒绝名单内（私有/回环/链路本地/基准测试/CGNAT）— 已拒绝对外请求', 'ssrf'],
      ['url host 10.0.0.1 is on the deny list (private/loopback/link-local/benchmark/CGNAT)', 'ssrf'],
      ['NO_EXECUTOR_CAPACITY_AVAILABLE: 没有可用的执行器 —— 所有在线执行器都已达到最大并发容量', 'capacity'],
      ['no_executor_capacity_available: every online executor has reached its maximum concurrent capacity', 'capacity'],
      ['[System] 部署卡在 PENDING：推送始终未开始', 'timeout'],
      ['[System] 部署超时（无心跳）——超过 30 分钟', 'timeout'],
      ['offlineReason=stale_timeout', 'timeout'],
      ['NO_AVAILABLE_EXECUTOR_FOR_SELECTION: 没有可用的在线执行器', 'offline'],
      ['连续 3 次推送部署命令到执行器均失败：connect ECONNREFUSED', 'offline'],
      ['[Stop not delivered] connect ECONNREFUSED', 'offline'],
      ['目标主机 internal.example 不在出网白名单中', 'egress'],
      ['拒绝探测受限网络地址（169.254.169.254，类别 link-local）', 'egress'],
    ];
    for (const [message, kind] of cases) {
      const hint = deploymentFailureHint(message);
      expect(hint.kind, message).toBe(kind);
      expect(hint.i18nKey, message).toBe(`appDeploy.failureHint.${kind}`);
    }
  });

  it('未知/空文案保守回退 generic，且 zh/en 成对提供全部 hint 词条', () => {
    expect(deploymentFailureHint()).toEqual({ kind: 'generic', i18nKey: 'appDeploy.failureHint.generic' });
    expect(deploymentFailureHint(null)).toEqual({ kind: 'generic', i18nKey: 'appDeploy.failureHint.generic' });
    expect(deploymentFailureHint('')).toEqual({ kind: 'generic', i18nKey: 'appDeploy.failureHint.generic' });
    expect(deploymentFailureHint('something unexpected happened')).toEqual({
      kind: 'generic',
      i18nKey: 'appDeploy.failureHint.generic',
    });
    for (const kind of ['ssrf', 'capacity', 'offline', 'timeout', 'egress', 'generic']) {
      const key = `appDeploy.failureHint.${kind}`;
      expect((zh as Record<string, string>)[key], key).toBeTruthy();
      expect((en as Record<string, string>)[key], key).toBeTruthy();
    }
  });
});

describe('失败部署行诊断提示与链接', () => {
  it('failed 行显示可执行提示与 /executors/:id 链接，且保留 statusMessage 复制入口', async () => {
    mockList([dep({
      statusMessage: 'NO_EXECUTOR_CAPACITY_AVAILABLE: 所有在线执行器都已达到最大并发容量',
    })]);
    renderPage();

    expect(await screen.findByText((zh as Record<string, string>)['appDeploy.failureHint.capacity'])).toBeTruthy();
    expect(linkTo('/executors/exec-1')?.textContent).toBe(
      (zh as Record<string, string>)['appDeploy.failureHint.link.viewExecutor'],
    );
    expect(linkTo('/executors')).toBeNull();
    expect(screen.getByText('复制')).toBeTruthy();
  });

  it('SSRF 文案提示核对 EXECUTOR_ALLOW_PRIVATE_NETWORK，且不给会 403 的链接', async () => {
    mockList([dep({
      executorId: null,
      statusMessage: 'SSRF_HOST_DENIED_PINNED: URL host 10.0.0.1 在拒绝名单内（私有/回环/链路本地）',
    })]);
    renderPage();

    const hint = await screen.findByText((zh as Record<string, string>)['appDeploy.failureHint.ssrf']);
    expect(hint.textContent).toContain('EXECUTOR_ALLOW_PRIVATE_NETWORK');
    expect(linkTo('/executor-network-policies')).toBeNull();
    expect(linkTo('/executors')).toBeNull();
    expect(screen.getByText('复制')).toBeTruthy();
  });

  it('ADMIN 的 egress 文案额外给 /executor-network-policies 链接，非 ADMIN 不出该链', async () => {
    const message = '目标主机 internal.example 不在出网白名单中';
    mockList([dep({ statusMessage: message })]);
    renderPage();
    expect(await screen.findByText((zh as Record<string, string>)['appDeploy.failureHint.egress'])).toBeTruthy();
    expect(linkTo('/executor-network-policies')).toBeNull();
    expect(linkTo('/executors/exec-1')).toBeTruthy();
    cleanup();

    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    renderPage();
    expect(await screen.findByText((zh as Record<string, string>)['appDeploy.failureHint.egress'])).toBeTruthy();
    expect(linkTo('/executor-network-policies')?.textContent).toBe(
      (zh as Record<string, string>)['appDeploy.failureHint.link.egressPolicy'],
    );
    expect(linkTo('/executors/exec-1')).toBeTruthy();
  });

  it('非 ADMIN 且无 executorId 时保留通用提示与复制入口，不渲染 403 链接', async () => {
    mockList([dep({ executorId: null, statusMessage: 'some opaque failure' })]);
    renderPage();

    expect(await screen.findByText((zh as Record<string, string>)['appDeploy.failureHint.generic'])).toBeTruthy();
    expect([...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))).toEqual([]);
    expect(screen.getByText('复制')).toBeTruthy();
  });

  it('非 failed 行（running / pending / deploying / stopped / upgrading）不显示诊断提示或链接', async () => {
    const statuses = ['running', 'pending', 'deploying', 'stopped', 'upgrading'];
    mockList(statuses.map((status, i) =>
      dep({ id: `dep-${i}`, status, executorId: `exec-${i}`, statusMessage: 'SSRF_HOST_DENIED_PINNED' }),
    ));
    renderPage();

    await waitFor(() => expect(screen.getAllByText('SSRF_HOST_DENIED_PINNED')).toHaveLength(statuses.length));
    for (const kind of ['ssrf', 'capacity', 'offline', 'timeout', 'egress', 'generic']) {
      expect(screen.queryByText((zh as Record<string, string>)[`appDeploy.failureHint.${kind}`])).toBeNull();
    }
    expect(linkTo('/executors/exec-0')).toBeNull();
  });
});
