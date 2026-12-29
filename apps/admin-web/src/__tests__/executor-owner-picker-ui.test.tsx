/**
 * executor-owner-picker-*：部署执行器归属收口 + 自助绑定申请前端契约。
 *
 * 钉住四条路径：
 *   ① 普通用户正常部署：首屏只取 picker/mine（不含未绑定设备）；
 *   ② ADMIN 正常部署仍见全量；
 *   ③ applyMode 仍可列全机队，但显式提示「跨设备申请需目标设备属主或管理员审批」；
 *   ④ 「无可用执行器」空态的「申请绑定设备」入口调用 POST /executors/:id/binding-request
 *      并显示「已提交，等待管理员批准」，已有 pending 申请如实展示状态。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import AppDeploymentPage from '../pages/AppDeploymentPage';
import { deploymentsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  deploymentsApi: { list: vi.fn(), deploy: vi.fn(), apply: vi.fn(), stop: vi.fn(), upgrade: vi.fn() },
  applicationsApi: { upgradeAll: vi.fn() },
}));
vi.mock('../api/executors', () => ({
  executorsApi: {
    list: vi.fn(),
    picker: vi.fn(),
    pickerMine: vi.fn(),
    mine: vi.fn(),
    bindable: vi.fn(),
    requestBinding: vi.fn(),
  },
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

const pickerItem = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  appName: `机器-${id}`,
  address: `10.0.0.${id}:8001`,
  status: 'online',
  runningTaskCount: 0,
  maxConcurrentTasks: 10,
  ...over,
});

beforeEach(() => {
  vi.mocked(deploymentsApi.list).mockReset().mockResolvedValue({ data: [], total: 0 } as never);
  vi.mocked(executorsApi.picker).mockReset().mockResolvedValue({
    items: [pickerItem('mine-1'), pickerItem('other-1')],
    total: 2, truncated: false, limit: 2000,
  } as never);
  vi.mocked(executorsApi.pickerMine).mockReset().mockResolvedValue({
    items: [pickerItem('mine-1')],
    total: 1, truncated: false, limit: 2000,
  } as never);
  vi.mocked(executorsApi.mine).mockReset().mockResolvedValue([
    { id: 'mine-1', appName: '机器-mine-1' },
  ] as never);
  vi.mocked(executorsApi.bindable).mockReset().mockResolvedValue({
    items: [
      { id: 'free-1', appName: '空闲机-1', address: '10.0.0.9:8001', status: 'online', pending: false },
    ],
    total: 1, truncated: false, limit: 50,
  } as never);
  vi.mocked(executorsApi.requestBinding).mockReset().mockResolvedValue({ status: 'pending' } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openDeployDropdown() {
  render(<AppDeploymentPage applicationId="app-1" />);
  const trigger = await waitFor(() => {
    const btn = screen.getByRole('button', { name: /新建部署|Create deployment/ });
    expect(btn.getAttribute('disabled')).toBeNull();
    return btn;
  });
  fireEvent.click(trigger);
  const modal = await waitFor(() => {
    const el = document.querySelector('.ant-modal');
    expect(el).toBeTruthy();
    return el as HTMLElement;
  });
  fireEvent.mouseDown(modal.querySelector<HTMLInputElement>('.ant-select-show-search input')!);
  return modal;
}

describe('executor-owner-picker-* — 正常部署与跨设备申请', () => {
  it('executor-owner-picker-普通用户正常部署 picker 不含未绑定设备', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });

    await openDeployDropdown();
    await waitFor(() => {
      const opts = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
      expect(opts).toHaveLength(1);
      expect(opts[0].textContent).toContain('机器-mine-1');
    });
    expect(document.body.textContent ?? '').not.toContain('机器-other-1');
    expect(executorsApi.pickerMine).toHaveBeenCalled();
    expect(executorsApi.picker).not.toHaveBeenCalled();
  });

  it('executor-owner-picker-ADMIN 仍见全部', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });

    await openDeployDropdown();
    await waitFor(() => {
      const opts = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
      expect(opts).toHaveLength(2);
      const text = opts.map((o) => o.textContent ?? '').join('|');
      expect(text).toContain('机器-mine-1');
      expect(text).toContain('机器-other-1');
    });
    expect(executorsApi.picker).toHaveBeenCalled();
  });

  it('executor-owner-picker-applyMode 仍可列全部且文案提示需审批', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });
    render(<AppDeploymentPage applicationId="app-1" />);

    const applyBtn = await waitFor(() => screen.getByRole('button', { name: /申请部署到他人设备|Apply to others/ }));
    fireEvent.click(applyBtn);
    const modal = await waitFor(() => {
      const el = document.querySelector('.ant-modal');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(modal.textContent).toContain('跨设备申请需目标设备属主或管理员审批');
    fireEvent.mouseDown(modal.querySelector<HTMLInputElement>('.ant-select-show-search input')!);
    await waitFor(() => {
      const opts = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
      expect(opts).toHaveLength(2);
      expect(opts.map((o) => o.textContent ?? '').join('|')).toContain('机器-other-1');
    });
  });
});

describe('executor-owner-picker-* — 自助绑定申请', () => {
  it('executor-owner-picker-申请绑定按钮调用正确接口并显示成功提示', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });
    vi.mocked(executorsApi.pickerMine).mockResolvedValue({
      items: [], total: 0, truncated: false, limit: 2000,
    } as never);
    vi.mocked(executorsApi.mine).mockResolvedValue([] as never);

    render(<AppDeploymentPage applicationId="app-1" />);
    const bindEntry = await waitFor(() =>
      screen.getByRole('button', { name: /申请绑定设备|Apply to bind a device/ }),
    );
    fireEvent.click(bindEntry);
    const modal = await waitFor(() => {
      const el = document.querySelector('.ant-modal');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(executorsApi.bindable).toHaveBeenCalled();

    // 选择可申请设备并填写理由
    fireEvent.mouseDown(modal.querySelector<HTMLInputElement>('.ant-select-show-search input')!);
    const option = await waitFor(() => {
      const opt = document.querySelector<HTMLElement>('.ant-select-item-option');
      expect(opt).toBeTruthy();
      return opt as HTMLElement;
    });
    fireEvent.click(option);
    const reason = modal.querySelector<HTMLTextAreaElement>('textarea')!;
    fireEvent.change(reason, { target: { value: '需要测试机' } });
    const submit = [...modal.querySelectorAll<HTMLElement>('button')]
      .find((b) => /提交申请|Submit request/.test(b.textContent ?? ''))!;
    fireEvent.click(submit);

    await waitFor(() => {
      expect(executorsApi.requestBinding).toHaveBeenCalledWith('free-1', '需要测试机');
      expect(document.body.textContent ?? '').toContain('已提交，等待管理员批准');
    });
  });

  it('executor-owner-picker-已有 pending 绑定申请展示状态', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });
    vi.mocked(executorsApi.pickerMine).mockResolvedValue({
      items: [], total: 0, truncated: false, limit: 2000,
    } as never);
    vi.mocked(executorsApi.mine).mockResolvedValue([] as never);
    vi.mocked(executorsApi.bindable).mockResolvedValue({
      items: [
        { id: 'free-1', appName: '空闲机-1', address: '10.0.0.9:8001', status: 'online', pending: true },
      ],
      total: 1, truncated: false, limit: 50,
    } as never);

    render(<AppDeploymentPage applicationId="app-1" />);
    const bindEntry = await waitFor(() =>
      screen.getByRole('button', { name: /申请绑定设备|Apply to bind a device/ }),
    );
    fireEvent.click(bindEntry);
    await waitFor(() => {
      expect(document.body.textContent ?? '').toContain('已提交，等待管理员批准');
    });
  });
});
