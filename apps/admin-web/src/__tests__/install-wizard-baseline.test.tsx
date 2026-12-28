/**
 * P1-22（UX-AUDIT-2026-09-21）：安装向导第 5 步的基线守卫。
 *
 * ## 这条守的是什么
 *
 * 第 5 步「执行器已上线」的判据是"**本次新出现的**在线执行器"
 * （findNewlyOnlineExecutor），它存在的唯一目的就是防"把已有执行器误判成新装的"
 * ——该函数自己的注释承认"这个缺陷没有任何守卫"。
 *
 * 而基线快照来自 `executorsApi.list()`。修复前，该调用失败时基线退化为**空集合**，
 * 于是判据退化成"任何在线执行器都算新"：在已有执行器的机队里，一次瞬时网络失败
 * 就会让向导在 5s 内打绿勾，并**印出另一台机器的名字和地址**。
 *
 * 与超时相比，**误报成功是更坏的失败**：用户拿着一个假的成功结论离开，而真正的
 * 执行器可能根本没连上。
 *
 * ## 断言
 *
 *  ① 基线拉取失败 → 停在发起检查的第 4 步，并在该步提供重试；
 *  ② 基线拉取成功 → 正常推进；步骤轨只允许按原路径返回。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../api/executors', () => ({
  executorsApi: {
    list: vi.fn(),
    getGroups: vi.fn(),
    getTags: vi.fn(),
    getInstallCmd: vi.fn().mockResolvedValue({ cmd: 'demo', adminApiUrl: 'https://example.invalid' }),
  },
}));
vi.mock('../api/executor-packages', () => ({
  executorPackagesApi: {
    list: vi.fn().mockResolvedValue([]),
    listLatest: vi.fn().mockResolvedValue([{ id: 'p', type: 'node', name: 'demo', platform: 'linux_amd64', fileSize: 1 }]),
    get: vi.fn(),
    download: vi.fn(),
  },
}));
vi.mock('../api/config', () => ({ configApi: { getExecutorToken: vi.fn().mockResolvedValue({ token: 'demo' }) } }));
vi.mock('../utils/error', () => ({ showApiError: vi.fn() }));

const mockNavigate = vi.fn();
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => ({}),
  useSearchParams: () => [new URLSearchParams('')],
  Link: (props: { to: string; children: React.ReactNode }) => (
    <a href={props.to}>{props.children}</a>
  ),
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

import ExecutorInstallWizardPage from '../pages/ExecutorInstallWizardPage';
import { executorsApi } from '../api/executors';

beforeEach(() => {
  mockNavigate.mockClear();
  vi.mocked(executorsApi.list).mockReset();
});

afterEach(() => cleanup());

const step = () => document.querySelector('[aria-current="step"]');

async function renderWizard() {
  render(<ExecutorInstallWizardPage />);
  fireEvent.click(await screen.findByRole('button', { name: /下一步|Next/ }));
  expect(step()?.getAttribute('aria-label')).toMatch(/^2 \/ 5/);
  expect(document.activeElement).toBe(step());
  fireEvent.mouseDown((await screen.findAllByRole('combobox'))[0]);
  await waitFor(() => expect(document.querySelector('.ant-select-item-option')).toBeTruthy());
  fireEvent.click(document.querySelector('.ant-select-item-option')!);
  fireEvent.click(screen.getByRole('button', { name: /下一步|Next/ }));
  await screen.findByRole('button', { name: /显示共享 Token|Show shared Token/ });
  fireEvent.click(screen.getByRole('button', { name: /获取安装命令|Get install command/ }));
  const verify = await screen.findByRole('button', { name: /下一步：等待|Next: verify/ });
  await act(async () => { fireEvent.click(verify); });
}

describe('P1-22: 安装向导基线守卫', () => {
  it('基线拉取失败时给出可重试的提示（不静默吞掉、不假装成功）', async () => {
    vi.mocked(executorsApi.list).mockRejectedValueOnce(new Error('network down')).mockResolvedValue([]);
    await renderWizard();
    const error = await screen.findByText(/无法获取当前执行器列表|Could not load the current executor list/);
    expect(step()?.getAttribute('aria-label')).toMatch(/^4 \/ 5/);
    expect(executorsApi.list).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /重新检测|Re-detect/ }));
    await waitFor(() => expect(step()?.getAttribute('aria-label')).toMatch(/^5 \/ 5/));
    expect(document.body.contains(error)).toBe(false);
    expect(executorsApi.list).toHaveBeenCalledTimes(2);
  });

  it('基线接口可达时不额外阻塞（正常路径不受守卫影响）', async () => {
    vi.mocked(executorsApi.list).mockResolvedValue([] as never);
    await renderWizard();

    await waitFor(() => expect(step()?.getAttribute('aria-label')).toMatch(/^5 \/ 5/));
    expect(executorsApi.list).toHaveBeenCalledTimes(1);
    const back = document.querySelectorAll('.install-progress button');
    expect(back).toHaveLength(1);
    fireEvent.click(back[0]);
    expect(step()?.getAttribute('aria-label')).toMatch(/^4 \/ 5/);
    expect(document.activeElement).toBe(step());
    expect(screen.getByTestId('install-network-mode')).toBeTruthy();
  });
});
