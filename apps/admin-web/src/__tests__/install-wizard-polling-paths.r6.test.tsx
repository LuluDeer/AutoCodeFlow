// @vitest-environment jsdom
/**
 * R6 / task-28b：安装向导轮询 `tick` 的**三条退出路径**逐路径行为用例。
 *
 * ## 为什么补这一组
 *
 * R5/task-24② 把「卸载后仍续期」修掉了（`aliveRef` + `scheduleNext()` 统一收口），
 * 但只钉了「卸载」一条路径。`tick` 里还有三条 `return`，各自的意图**不同**：
 *
 *  ① **超时**（`elapsed >= POLL_TIMEOUT_MS`）：`stopPolling()` + `setPollTimedOut(true)`
 *     后 return —— 语义是**终止**（300s 窗口到点，不再续期，界面转超时指引）。
 *  ② **已找到**（`findNewlyOnlineExecutor` 命中）：`stopPolling()` + `setFoundExecutor()`
 *     后 return —— 语义同样是**终止**（目的已达成，继续轮询纯属白打全量列表）。
 *  ③ **不可见**（`document.visibilityState !== 'visible'`）：跳过**本次请求**、
 *     **仍续期**下一拍 —— 语义是**暂停请求而不是停轮询**（PERF-10 已签字的口径：
 *     用户标准动作就是切到另一台机器装执行器，切回来下一拍必须照常检测；
 *     计时也不暂停，超时照真实时间走）。
 *
 * 三条路径此前都没有行为层用例：源码契约（PERF-10）只钉了「不可见分支里有
 * setTimeout 字面量」，没有任何用例能发现「已找到之后还在每 5s 打 /executors」
 * 或「不可见之后再也不恢复」。本文件用假时钟 + 真实渲染逐路径钉住，并配一条
 * **控制组**（正常 tick 仍按周期打请求），防止「全都不续期」式的假绿。
 *
 * ## 判据
 *
 * 计数取 `executorsApi.list` 的调用次数；时间推进用 `advanceTimersByTimeAsync`。
 * 第 5 步的基线请求（`handleGoToStep4` 里那一次）计入基线，断言一律用**增量**。
 *
 * ## 反证（实测）
 *
 *  · 已找到分支去掉 `stopPolling()` + `return`（改为落回 `scheduleNext()`）⇒
 *    「已找到后不再续期」红（+12 拍各 +1）；
 *  · 不可见分支去掉续期（只 `return`）⇒「恢复可见后按周期恢复」红（永不恢复）。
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

const POLL_INTERVAL_MS = 5_000;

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

/** 一台「本次新出现」的在线执行器（id 不在基线集合里 ⇒ 判据命中）。 */
const NEW_EXECUTOR = {
  id: 'ex-new',
  appName: 'fresh-executor',
  address: '10.0.0.9:9100',
  status: 'online',
  cpuUsage: 0,
  memUsage: 0,
  runningTaskCount: 0,
  lastHeartbeat: '2026-01-01T00:00:00.000Z',
};

let visibility: DocumentVisibilityState;

const calls = () => vi.mocked(executorsApi.list).mock.calls.length;

/** 推进假时钟并让 React 落地所有状态更新。 */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({
    media, matches: false, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
    removeEventListener: vi.fn(), dispatchEvent: () => false,
  }) as never);
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  // shouldAdvanceTime：假时钟自动推进真实时间 ⇒ waitFor/findBy 能完成，同时
  // setTimeout 仍可被 advanceTimersByTime 精确驱动（与 R5 卸载用例同款）。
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

/** 一路走到第 5 步（基线请求已发出，轮询已启动）。 */
async function gotoAwaitStep() {
  render(<ExecutorInstallWizardPage />);

  fireEvent.click(await screen.findByRole('button', { name: /下一步|Next/ }));

  const combos = await screen.findAllByRole('combobox');
  fireEvent.mouseDown(combos[0]);
  const options = await waitFor(() => {
    const all = Array.from(document.querySelectorAll('.ant-select-item-option'));
    expect(all.length).toBeGreaterThan(0);
    return all;
  });
  fireEvent.click(options[0]);

  const next1 = await waitFor(() => {
    const enabled = screen.getAllByRole('button', { name: /下一步|Next/ })
      .find((b) => !(b as HTMLButtonElement).disabled);
    expect(enabled).toBeTruthy();
    return enabled as HTMLElement;
  });
  fireEvent.click(next1);

  fireEvent.click(await screen.findByRole('button', { name: /获取安装命令/ }));
  fireEvent.click(await screen.findByRole('button', { name: /下一步：等待执行器上线/ }));

  await waitFor(() => expect(calls()).toBe(1));
}

describe('R6/task-28b：tick 三条退出路径的逐路径行为', () => {
  it('超时路径：到点即终止，之后推进 N 拍不再发请求', async () => {
    await gotoAwaitStep();
    const baseline = calls();

    // 到 295s：59 拍（5s…295s）全部按周期发出。下界断言而非等值：假时钟
    // 开了 shouldAdvanceTime（waitFor 需要它），真实耗时会计入假时钟，极端
    // 负载下可能多出一拍——那不影响本用例要钉的「到点后不续期」。
    await advance(295_000);
    const beforeTimeout = calls() - baseline;
    expect(beforeTimeout).toBeGreaterThanOrEqual(59);

    // 300s 那一拍判超时：stopPolling + 超时态，**不发请求**
    await advance(POLL_INTERVAL_MS);
    expect(calls() - baseline).toBe(beforeTimeout);
    expect(await screen.findByText(/验证超时/)).toBeTruthy();

    // 再推进 12 拍：终止语义 ⇒ 请求数不增（这一条必须是精确等值）
    await advance(60_000);
    expect(calls() - baseline).toBe(beforeTimeout);
  });

  it('已找到路径：命中后终止轮询，之后推进 N 拍不再发请求', async () => {
    await gotoAwaitStep();

    // 下一拍返回「本次新出现的在线执行器」
    vi.mocked(executorsApi.list).mockResolvedValue([NEW_EXECUTOR] as never);
    await advance(POLL_INTERVAL_MS);
    expect(await screen.findByText(/执行器已上线/)).toBeTruthy();

    // 命中那一拍的请求数就是此后不该再变的基准（不写死 1：shouldAdvanceTime
    // 下真实耗时可能让基线之后多出一拍，与本用例要钉的语义无关）。
    const atFound = calls();

    // 目的已达成 ⇒ 不得再续期（缺陷实现会每拍 +1）
    await advance(60_000);
    expect(calls()).toBe(atFound);
  });

  it('不可见路径：隐藏期间不打请求，恢复可见后下一拍恢复', async () => {
    await gotoAwaitStep();
    const baseline = calls();

    visibility = 'hidden';
    await advance(30_000); // 6 拍
    expect(calls() - baseline).toBe(0);

    // 隐藏期间定时器链仍在（只是不发请求）：再 6 拍依旧 0
    await advance(30_000);
    expect(calls() - baseline).toBe(0);

    // 恢复可见：下一拍必须真的恢复请求（缺陷实现这里恒为 0——链条已断）
    visibility = 'visible';
    await advance(POLL_INTERVAL_MS);
    const afterResume = calls() - baseline;
    expect(afterResume).toBeGreaterThanOrEqual(1);

    // 恢复后回到常规周期（不是只恢复一拍）
    await advance(POLL_INTERVAL_MS);
    expect(calls() - baseline).toBeGreaterThan(afterResume);
  });

  it('控制组：可见且未命中时按 5s 周期持续请求（防「全都不续期」假绿）', async () => {
    await gotoAwaitStep();
    const baseline = calls();

    await advance(15_000); // 3 拍
    expect(calls() - baseline).toBeGreaterThanOrEqual(3);
    await advance(10_000); // 再 2 拍
    expect(calls() - baseline).toBeGreaterThanOrEqual(5);
  });
});
