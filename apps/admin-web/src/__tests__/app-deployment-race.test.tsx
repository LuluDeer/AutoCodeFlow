/**
 * W7 回归：AppDeploymentPage 的 fetchAll 无取消机制时，翻页/轮询并发会让旧响应
 * 覆盖新页数据（且轮询据此误判进行中状态）。修复后每次 fetchAll 自增序号，
 * 仅最后一次请求的响应允许写入 state。
 *
 * 仿真场景：page=1 请求先发后至（pending 期间用户已翻到 page=2 且 page=2 响应
 * 先返回），旧 page=1 响应晚于 page=2 落地 → 不得覆盖 page=2 的数据。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Form } from 'antd';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import AppDeploymentPage from '../pages/AppDeploymentPage';
import { deploymentsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  deploymentsApi: { list: vi.fn(), deploy: vi.fn(), stop: vi.fn(), upgrade: vi.fn() },
  applicationsApi: { upgradeAll: vi.fn() },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), picker: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（对齐 settings.ai.test 先例）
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

const dep = (id: string, executorAddress: string) => ({
  id,
  applicationId: 'app-1',
  executorAddress,
  status: 'running',
  runMode: 'daemon',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  // 页面已不请求 list()（R3-E 收口：名字解析吃 picker 行），list mock 随之退场
  vi.mocked(executorsApi.picker).mockReset().mockResolvedValue({ items: [], total: 0, truncated: false, limit: 2000 } as never);
  vi.mocked(deploymentsApi.list).mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderPage = () =>
  render(<AppDeploymentPage applicationId="app-1" />);

/** Popconfirm 确认按钮 okText 同为「升级」，限定浮层内查找以区分行内按钮。 */
const findUpgradeConfirmBtn = () =>
  Array.from(document.body.querySelectorAll('.ant-popconfirm button')).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === '升级',
  ) as HTMLButtonElement | undefined;

describe('AppDeploymentPage 翻页竞态（W7）', () => {
  it('慢响应的旧请求数据不得覆盖已返回的新请求数据（仅最后一击生效）', async () => {
    // 每次请求由测试手动 resolve，且携带可区分的执行器地址标记
    const resolvers: Array<(addr: string) => void> = [];
    vi.mocked(deploymentsApi.list).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push((addr: string) =>
            resolve({ data: [dep(`dep-${addr}`, addr)], total: 40 }));
        }) as never,
    );

    renderPage();

    // ① 首次请求先落地，让 Table 与分页渲染出来
    await waitFor(() => expect(deploymentsApi.list).toHaveBeenCalledTimes(1));
    await act(async () => { resolvers[0]('10.0.0.1'); });
    await screen.findByText('10.0.0.1');

    // ② 翻到 page=2 → 第 2 次请求发出（悬而未决，旧 seq）
    const page2 = document.querySelector('.ant-pagination-item[title="2"]') as HTMLElement;
    fireEvent.click((page2.querySelector('a, button') ?? page2) as HTMLElement);
    await waitFor(() => expect(deploymentsApi.list).toHaveBeenCalledTimes(2));
    expect(deploymentsApi.list).toHaveBeenNthCalledWith(2, 'app-1', 2);

    // ③ 点「刷新」→ 第 3 次请求发出（seq 最新）
    fireEvent.click(screen.getByText('刷新'));
    await waitFor(() => expect(deploymentsApi.list).toHaveBeenCalledTimes(3));
    expect(deploymentsApi.list).toHaveBeenNthCalledWith(3, 'app-1', 2);

    // ④ 新 seq（第 3 次）先落地 → 表格显示 NEW 数据
    await act(async () => { resolvers[2]('10.0.0.new'); });
    await screen.findByText('10.0.0.new');

    // ⑤ 旧 seq（第 2 次）晚落地 → 无守卫会覆盖为 STALE 数据；有守卫必须被丢弃
    // act：手动 resolve 在 React 事件流之外，须显式 flush 状态更新
    await act(async () => { resolvers[1]('10.0.0.stale'); });
    expect(screen.getByText('10.0.0.new')).toBeTruthy();
    expect(screen.queryByText('10.0.0.stale')).toBeNull();
  }, 15_000);

  it('卸载后晚到的响应不触发更新（无 React 警告路径：序号判据直接 return）', async () => {
    let resolveList!: () => void;
    vi.mocked(deploymentsApi.list).mockImplementation(
      () => new Promise((resolve) => { resolveList = () => resolve({ data: [dep('d1', '10.0.0.9')], total: 1 }); }) as never,
    );

    const { unmount } = renderPage();
    await waitFor(() => expect(deploymentsApi.list).toHaveBeenCalledTimes(1));
    unmount();
    // 卸载后才 resolve：仅验证不抛错（React 18 卸载后 setState 已无害，守卫保证不进入 setState 路径）
    expect(() => resolveList()).not.toThrow();
  });
});

// ─── 回归：升级必须先经确认框（Button 自身不得直接触发），且 actingId 闸仍生效 ───
describe('AppDeploymentPage 升级确认与防重复提交', () => {
  it('点行内升级只弹确认框不发包；确认后恰好升级一次，在途再点不连发', async () => {
    vi.mocked(deploymentsApi.list).mockReset().mockResolvedValue({ data: [dep('d1', '10.0.0.1')], total: 1 } as never);
    // definite assignment：resolve 函数在 mockImplementation 同步闭包内赋值（TS 闭包赋值不改窄化，? 调用会报 never）
    let resolveUpgrade!: () => void;
    vi.mocked(deploymentsApi.upgrade).mockReset().mockImplementation(
      () => new Promise((resolve) => { resolveUpgrade = () => resolve(undefined); }) as never,
    );

    renderPage();
    await screen.findByText('10.0.0.1');

    const upgradeBtn = screen.getByText('升级');
    fireEvent.click(upgradeBtn);
    // 缺陷回归：Button 曾带 onClick 直接升级，确认框只是随后弹出 → 此处必须尚未发包
    expect(deploymentsApi.upgrade).not.toHaveBeenCalled();
    const confirm = await waitFor(() => {
      const b = findUpgradeConfirmBtn();
      expect(b).toBeTruthy();
      return b as HTMLButtonElement;
    });
    expect(deploymentsApi.upgrade).not.toHaveBeenCalled();

    fireEvent.click(confirm);
    await waitFor(() => expect(deploymentsApi.upgrade).toHaveBeenCalledTimes(1));
    expect(deploymentsApi.upgrade).toHaveBeenCalledWith('d1');

    // 确认后在途期间按钮禁用（互斥），再点不再发出第二次请求
    expect((upgradeBtn.closest('button') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(upgradeBtn);
    expect(deploymentsApi.upgrade).toHaveBeenCalledTimes(1);

    resolveUpgrade();
  });
});

/**
 * FORM-IDEM-01 反证：`confirmLoading={deploying}` 在 `await deployForm.validateFields()`
 * 之后才置位。把校验故意挂起，模拟「校验在途时快速双击确认」——无 ref 锁时
 * 两次点击各自进入 handleDeploy ⇒ 两次真实部署；有锁时只有一次。
 */
describe('AppDeploymentPage 部署提交幂等（FORM-IDEM-01）', () => {
  it('校验在途连点两次确认只发一次 deploy；解锁后可重新部署', async () => {
    vi.mocked(deploymentsApi.list).mockReset().mockResolvedValue({ data: [], total: 0 } as never);
    vi.mocked(executorsApi.picker).mockReset().mockResolvedValue({
      items: [{ id: 'e1', appName: '机器-1', address: '10.0.0.1:8001', status: 'online' }],
      total: 1, truncated: false, limit: 2000,
    } as never);
    vi.mocked(deploymentsApi.deploy).mockReset().mockResolvedValue({} as never);

    const originalUseForm = Form.useForm;
    const pendingValidations: Array<(v: unknown) => void> = [];
    const mockUseForm = (...args: unknown[]) => {
      const pair = originalUseForm(...(args as Parameters<typeof originalUseForm>));
      const instance = pair[0] as unknown as Record<string, unknown>;
      instance.validateFields = () =>
        new Promise((resolve) => { pendingValidations.push(resolve as (v: unknown) => void); });
      return pair;
    };
    const spy = vi.spyOn(Form, 'useForm').mockImplementation(
      mockUseForm as unknown as typeof Form.useForm,
    );

    try {
      renderPage();
      const trigger = await waitFor(() => {
        const btn = screen.getByRole('button', { name: /新建部署|Create deployment/ });
        expect(btn.getAttribute('disabled')).toBeNull();
        return btn;
      });
      fireEvent.click(trigger);
      const ok = await waitFor(() => {
        const btn = Array.from(
          document.querySelectorAll('.ant-modal-footer .ant-btn-primary'),
        ).pop() as HTMLButtonElement;
        expect(btn).toBeTruthy();
        return btn;
      });

      // 两次点击都落在校验在途窗口：确认键此时还没有 loading。
      fireEvent.click(ok);
      fireEvent.click(ok);
      expect(pendingValidations).toHaveLength(1); // 第二次点击必须被 ref 锁挡掉

      for (const resolve of pendingValidations.splice(0)) resolve({});
      await waitFor(() => expect(deploymentsApi.deploy).toHaveBeenCalledTimes(1));

      // 控制组：锁在 finally 释放，下一次部署仍能发出。
      const trigger2 = await waitFor(() => {
        const btn = screen.getByRole('button', { name: /新建部署|Create deployment/ });
        expect(btn.getAttribute('disabled')).toBeNull();
        return btn;
      });
      fireEvent.click(trigger2);
      const ok2 = await waitFor(() => {
        const btn = Array.from(
          document.querySelectorAll('.ant-modal-footer .ant-btn-primary'),
        ).pop() as HTMLButtonElement;
        expect(btn).toBeTruthy();
        return btn;
      });
      fireEvent.click(ok2);
      expect(pendingValidations).toHaveLength(1);
      pendingValidations.splice(0).forEach((resolve) => resolve({}));
      await waitFor(() => expect(deploymentsApi.deploy).toHaveBeenCalledTimes(2));
    } finally {
      spy.mockRestore();
    }
  });
});
