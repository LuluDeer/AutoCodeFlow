// @vitest-environment jsdom
/**
 * R5 / task-24 缺陷②：安装向导的轮询 `tick` 在 `await` 之后**无条件续期**
 * （`ExecutorInstallWizardPage.tsx:371`）。
 *
 * ## 缺陷
 *
 * `tick` 末尾无条件 `pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS)`，
 * 而 `await executorsApi.list()` 落地时组件可能**已经卸载**（用户离开向导去
 * 执行器列表页 / 点「重新安装」回第 1 步）。卸载时 `stopPolling()` 只清掉
 * **当时挂着的那一个** timer；正在飞行的那一拍在 await 之后又把下一拍排上，
 * 于是定时器链在组件消失后继续每 5s 打一次**全量** `GET /executors`，
 * 最长持续到 300s 超时窗口（`POLL_TIMEOUT_MS`）。
 *
 * 危害：用户已经离开的页面继续刷后端（全量执行器列表是大对象），且没有任何
 * 可见反馈能解释这批请求——与 PERF-10（隐藏态白打请求）同族，但更糟：那个
 * 至少还有页面在轮询。
 *
 * ## 判据（确定性：假时钟 + 悬挂的响应 + 计数）
 *
 *  ① 走到第 5 步 ⇒ 基线请求 1 次；推进 5s ⇒ 第 2 拍发出且**悬而未决**；
 *  ② `unmount()`（等价离开向导）后**才**让那拍响应落地；
 *  ③ 再推进 6 拍（30s）⇒ 请求数**不再增加**。
 *
 * 关键在 ②③ 的顺序：缺陷只在「await 落地晚于卸载」时发作，把响应提前放行
 * 就测不到（tick 会在卸载前把下一拍排好，`stopPolling` 恰好能清掉它）。
 *
 * 反证：删掉 `alive` 判据 ⇒ ③ 立即红（实测：卸载后 6 拍各 +1）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../api/executors', () => ({
  executorsApi: {
    list: vi.fn(),
    getGroups: vi.fn(),
    getTags: vi.fn(),
    getInstallCmd: vi.fn(),
    installCommand: vi.fn(),
  },
}));
vi.mock('../api/executor-packages', () => ({
  executorPackagesApi: {
    list: vi.fn().mockResolvedValue([]),
    listLatest: vi.fn(),
    get: vi.fn(),
    download: vi.fn(),
  },
}));
vi.mock('../api/config', () => ({ configApi: { getExecutorToken: vi.fn() } }));

const mockNavigate = vi.fn();
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => ({}),
  useSearchParams: () => [new URLSearchParams('')],
  Link: (props: { to: string; children: React.ReactNode }) => <a href={props.to}>{props.children}</a>,
}));

import ExecutorInstallWizardPage from '../pages/ExecutorInstallWizardPage';
import { executorsApi } from '../api/executors';
import { executorPackagesApi } from '../api/executor-packages';
import { configApi } from '../api/config';

const PKG = {
  id: 'p1',
  name: 'pkg-node-linux',
  version: '1.0.0',
  type: 'node' as const,
  platform: 'linux',
  fileSize: 1024,
  checksum: 'abc',
  changelog: '',
  downloadUrl: '/x',
  createdAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({
    media, matches: false, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
    removeEventListener: vi.fn(), dispatchEvent: () => false,
  }) as never);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  // shouldAdvanceTime：假时钟自动推进真实时间 ⇒ waitFor 能正常完成，同时
  // setTimeout/setInterval 可被 advanceTimersByTime 精确驱动（既有先例
  // executor-packages-polling-silent.test.tsx 同款）。
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(executorPackagesApi.listLatest).mockResolvedValue([PKG] as never);
  vi.mocked(configApi.getExecutorToken).mockResolvedValue({ token: 'secret-token' } as never);
  vi.mocked(executorsApi.getInstallCmd).mockResolvedValue({
    cmd: 'curl -fsSL http://x/install.sh | bash',
    token: 'secret-token',
    adminApiUrl: 'http://admin.example',
  } as never);
  vi.mocked(executorsApi.list).mockReset().mockResolvedValue([] as never);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** 一路走到第 5 步（轮询已启动，基线请求已发出）。 */
async function gotoAwaitStep() {
  render(<ExecutorInstallWizardPage />);

  // 第 0 步 → 第 1 步
  fireEvent.click(await screen.findByRole('button', { name: /下一步|Next/ }));

  // 第 1 步：选类型（antd v6 Select：mousedown 打开，选项在 body portal）
  const combos = await screen.findAllByRole('combobox');
  fireEvent.mouseDown(combos[0]);
  const options = await waitFor(() => {
    const all = Array.from(document.querySelectorAll('.ant-select-item-option'));
    expect(all.length).toBeGreaterThan(0);
    return all;
  });
  fireEvent.click(options[0]);

  // 第 1 步 → 第 2 步（触发 fetchSharedToken）
  const next1 = await waitFor(() => {
    const enabled = screen.getAllByRole('button', { name: /下一步|Next/ })
      .find((b) => !(b as HTMLButtonElement).disabled);
    expect(enabled).toBeTruthy();
    return enabled as HTMLElement;
  });
  fireEvent.click(next1);

  // 第 2 步 → 第 3 步（生成安装命令）
  fireEvent.click(await screen.findByRole('button', { name: /获取安装命令/ }));

  // 第 3 步 → 第 5 步（取基线 + 启动轮询）
  fireEvent.click(await screen.findByRole('button', { name: /下一步：等待执行器上线/ }));

  // 基线请求已发出
  await waitFor(() => expect(vi.mocked(executorsApi.list).mock.calls.length).toBe(1));
}

describe('R5/task-24②：卸载后轮询不得继续打 /executors', () => {
  it('卸载后才落地的 tick 不得续期：再推进 6 拍请求数不增', async () => {
    await gotoAwaitStep();

    // 第 2 拍：响应悬挂（模拟慢后端 / 用户在此期间离开）
    let releaseTick: (v: unknown[]) => void = () => {};
    vi.mocked(executorsApi.list).mockImplementationOnce(
      () => new Promise((resolve) => { releaseTick = resolve as (v: unknown[]) => void; }) as never,
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(vi.mocked(executorsApi.list).mock.calls.length).toBe(2); // 基线 + 悬挂中的那拍

    // ② 卸载（等价离开向导）—— 此刻 tick 正卡在 await
    cleanup();

    // 卸载**之后**才让那拍落地
    await act(async () => { releaseTick([]); });

    // ③ 再推进 6 拍：缺陷实现会每拍 +1（共 +6）
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(vi.mocked(executorsApi.list).mock.calls.length).toBe(2);
  }, 30_000);
});
