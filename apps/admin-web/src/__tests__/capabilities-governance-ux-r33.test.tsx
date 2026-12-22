/**
 * R33 · 能力治理 UX：移交前后值差异预览 + 启停真实 pending / 失败可见反馈。
 *
 * 纯函数：buildTransferDiff / isTransferDraftComplete / capabilitySourceSummary。
 * 组件：TransferDiffPreview 接线进 transfer 弹窗；启停按钮的同步防重、loading、
 * 「成功后才报喜」、失败 toast + 行内 role=alert、重试清错。
 * 口径：不改后端契约；不用 canToggleMarketplace 当通用启停 gate（builtin 仍可启停）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CapabilitiesPage from '../pages/CapabilitiesPage';
import { capabilitiesApi, type Capability } from '../api/capabilities';
import { useIsMobile } from '../hooks/useIsMobile';
import { message } from '../utils/toast';
import i18n from '../i18n';
import type { AuthUser } from '../store/auth';
import {
  buildTransferDiff,
  capabilitySourceSummary,
  isTransferDraftComplete,
} from '../pages/capabilities-page/governance-ux-r33';

const authState = vi.hoisted(() => ({
  user: { id: 7, username: 'tester', role: 'admin' } as AuthUser | null,
}));

vi.mock('../api/capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/capabilities')>();
  return {
    ...actual,
    capabilitiesApi: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      resolve: vi.fn(),
      dump: vi.fn(),
      transfer: vi.fn(),
    },
  };
});

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: vi.fn() }));

vi.mock('../store/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/auth')>();
  const fakeHook = ((
    selector?: (s: ReturnType<typeof actual.useAuthStore.getState>) => unknown,
  ) =>
    selector
      ? selector({ ...actual.useAuthStore.getState(), user: authState.user })
      : (undefined as never)) as typeof actual.useAuthStore;
  return { ...actual, useAuthStore: Object.assign(fakeHook, actual.useAuthStore) };
});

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

const CAP: Capability = {
  id: '11111111-2222-4333-8444-555555555555',
  key: 'browser',
  kind: 'mcp',
  label: '浏览器能力',
  description: '浏览器自动化',
  version: '1.2.0',
  source: { type: 'builtin' },
  visibility: 'global',
  scope: { mode: 'managed', guidance: 'L2' },
  manifest: { timeout: 60 },
  enabled: true,
  createdBy: null,
  owner: 'user:42|alice',
  backer: 'role:platform-eng',
  versionPin: null,
  attestation: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

/** 治理字段为空的第二行：证明「当前未设置（空）」的展示。 */
const UNGOVERNED: Capability = {
  ...CAP,
  id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  key: 'filesystem',
  label: '文件能力',
  source: { type: 'registry', ref: 'local' },
  enabled: false,
  owner: null,
  backer: null,
};

function renderPage() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CapabilitiesPage />
    </QueryClientProvider>,
  );
}

async function openTransferModal(key = 'browser') {
  fireEvent.click(screen.getByRole('button', { name: `移交能力 ${key}` }));
  return screen.findByRole('dialog');
}

/** 取最近一个未隐藏的 Popconfirm 浮层（antd 关闭后旧节点可能仍留在 DOM）。 */
function openPopover(): HTMLElement | null {
  const all = Array.from(
    document.querySelectorAll('.ant-popover, .ant-popconfirm'),
  ) as HTMLElement[];
  const visible = all.filter((el) => !el.classList.contains('ant-popover-hidden'));
  return visible.length ? visible[visible.length - 1] : null;
}

async function waitPopover() {
  return waitFor(() => {
    const el = openPopover();
    expect(el).toBeTruthy();
    return el as HTMLElement;
  });
}

async function openToggleConfirm(label: '停用' | '启用') {
  fireEvent.click(screen.getByRole('button', { name: label }));
  return waitPopover();
}

/** 失败后 antd 的 loading icon 在 jsdom 里停在 motion-leave（aria-label=loading），按 testid 点更稳。 */
async function openToggleConfirmFromTestId(testId: string) {
  fireEvent.click(screen.getByTestId(testId));
  return waitPopover();
}

function popconfirmOk(pop: HTMLElement): HTMLButtonElement {
  return pop.querySelector('.ant-btn-primary') as HTMLButtonElement;
}

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  vi.mocked(useIsMobile).mockReturnValue(false);
  authState.user = { id: 7, username: 'tester', role: 'admin' };
  vi.mocked(capabilitiesApi.list).mockReset().mockResolvedValue([CAP, UNGOVERNED]);
  vi.mocked(capabilitiesApi.create).mockReset().mockResolvedValue(CAP);
  vi.mocked(capabilitiesApi.update).mockReset().mockResolvedValue({ ...CAP, enabled: false });
  vi.mocked(capabilitiesApi.remove).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(capabilitiesApi.transfer).mockReset().mockResolvedValue(CAP);
  vi.mocked(capabilitiesApi.resolve).mockReset().mockResolvedValue({
    key: 'browser',
    effective: {},
    decision: 'ask',
  });
  vi.mocked(capabilitiesApi.dump).mockReset().mockResolvedValue({ key: 'browser', dump: [] });
  vi.mocked(message.success).mockClear();
  vi.mocked(message.error).mockClear();
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('zh');
});

describe('R33 纯函数 · buildTransferDiff', () => {
  it('展示当前值→新值：trim 新值，标出 changed / same', () => {
    const rows = buildTransferDiff(
      { owner: 'user:42|alice', backer: 'role:platform-eng' },
      { owner: '  user:43|bob  ', backer: 'role:platform-eng' },
    );
    expect(rows).toEqual([
      {
        field: 'owner',
        current: 'user:42|alice',
        next: 'user:43|bob',
        status: 'changed',
      },
      {
        field: 'backer',
        current: 'role:platform-eng',
        next: 'role:platform-eng',
        status: 'same',
      },
    ]);
    expect(isTransferDraftComplete(rows)).toBe(true);
  });

  it('空草稿 = missing（必填未填，不是清空）；空白输入同样 missing', () => {
    const rows = buildTransferDiff(
      { owner: null, backer: 'role:platform-eng' },
      { owner: '   ', backer: '' },
    );
    expect(rows[0]).toEqual({ field: 'owner', current: null, next: '', status: 'missing' });
    expect(rows[1].status).toBe('missing');
    expect(isTransferDraftComplete(rows)).toBe(false);
  });

  it('当前 null + 填新值 = changed；target 为 null 也不炸', () => {
    expect(
      buildTransferDiff({ owner: null, backer: null }, { owner: 'a', backer: 'b' }).map(
        (row) => row.status,
      ),
    ).toEqual(['changed', 'changed']);
    expect(
      buildTransferDiff(null, { owner: '', backer: '' }).every(
        (row) => row.status === 'missing',
      ),
    ).toBe(true);
  });
});

describe('R33 纯函数 · capabilitySourceSummary', () => {
  it('只陈述现有 source（类型 + ref），不声称后端资格', () => {
    expect(capabilitySourceSummary(i18n.t, { type: 'builtin' })).toBe('内置（builtin）');
    expect(
      capabilitySourceSummary(i18n.t, { type: 'npm', ref: ' demo@marketplace ' }),
    ).toBe('npm 包（npm） · demo@marketplace');
  });

  it('缺失来源 → 未知来源', () => {
    expect(capabilitySourceSummary(i18n.t, undefined)).toBe('未知来源');
  });
});

describe('R33 · 移交弹窗前后值差异预览', () => {
  it('展示当前 owner/backer → 新值，输入实时更新，空值语义可见', async () => {
    renderPage();
    await screen.findByText('browser');
    const dialog = await openTransferModal();

    expect(within(dialog).getByTestId('transfer-diff-owner-current').textContent).toBe(
      'user:42|alice',
    );
    expect(within(dialog).getByTestId('transfer-diff-backer-current').textContent).toBe(
      'role:platform-eng',
    );
    // 初始两项都未填写：新值列与状态都说明「必填未填」，而不是清空。
    expect(within(dialog).getByTestId('transfer-diff-owner-next').textContent).toBe('尚未填写');
    expect(within(dialog).getByTestId('transfer-diff-owner').textContent).toContain('必填，未填写');
    expect(within(dialog).getByTestId('transfer-diff-backer').textContent).toContain('必填，未填写');
    expect(dialog.textContent).toContain('留空不会清空原值');

    fireEvent.change(within(dialog).getByTestId('transfer-owner'), {
      target: { value: '  user:43|bob  ' },
    });
    expect(within(dialog).getByTestId('transfer-diff-owner-next').textContent).toBe(
      'user:43|bob',
    );
    expect(within(dialog).getByTestId('transfer-diff-owner').textContent).toContain('将变更');

    fireEvent.change(within(dialog).getByTestId('transfer-backer'), {
      target: { value: 'role:platform-eng' },
    });
    expect(within(dialog).getByTestId('transfer-diff-backer').textContent).toContain('与原值相同');

    fireEvent.change(within(dialog).getByTestId('transfer-owner'), {
      target: { value: '   ' },
    });
    expect(within(dialog).getByTestId('transfer-diff-owner-next').textContent).toBe('尚未填写');
    expect(within(dialog).getByTestId('transfer-diff-owner').textContent).toContain('必填，未填写');
    const submit = within(dialog).getByRole('button', { name: /提\s*交/ }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it('当前 owner/backer 为 null 时显示「未设置（空）」，填新值即 changed', async () => {
    renderPage();
    await screen.findByText('filesystem');
    const dialog = await openTransferModal('filesystem');

    expect(within(dialog).getByTestId('transfer-diff-owner-current').textContent).toBe(
      '未设置（空）',
    );
    expect(within(dialog).getByTestId('transfer-diff-backer-current').textContent).toBe(
      '未设置（空）',
    );
    fireEvent.change(within(dialog).getByTestId('transfer-owner'), {
      target: { value: 'user:43|bob' },
    });
    expect(within(dialog).getByTestId('transfer-diff-owner').textContent).toContain('将变更');
  });

  it('在途期间确认键 loading 且不重复提交；成功前不报喜，提交体仍 trim 后双签', async () => {
    let resolveTransfer!: (value: Capability) => void;
    vi.mocked(capabilitiesApi.transfer).mockReturnValue(
      new Promise<Capability>((resolve) => {
        resolveTransfer = resolve;
      }),
    );
    renderPage();
    await screen.findByText('browser');
    const dialog = await openTransferModal();
    fireEvent.change(within(dialog).getByTestId('transfer-owner'), {
      target: { value: ' user:43|bob ' },
    });
    fireEvent.change(within(dialog).getByTestId('transfer-backer'), {
      target: { value: ' role:new-owner ' },
    });
    const submit = within(dialog).getByRole('button', { name: /提\s*交/ });
    fireEvent.click(submit);

    await waitFor(() => expect(capabilitiesApi.transfer).toHaveBeenCalledTimes(1));
    expect(capabilitiesApi.transfer).toHaveBeenCalledWith(CAP.id, {
      owner: 'user:43|bob',
      backer: 'role:new-owner',
    });
    expect(message.success).not.toHaveBeenCalled();
    fireEvent.click(submit);
    expect(capabilitiesApi.transfer).toHaveBeenCalledTimes(1);

    resolveTransfer(CAP);
    await waitFor(() => expect(message.success).toHaveBeenCalled());
  });
});

describe('R33 · 启停真实 pending / 防重 / 失败可见', () => {
  it('builtin 仍可启停：确认框陈述现有来源；在途按钮 loading/disabled，重复确认只发一发', async () => {
    let resolveUpdate!: (value: Capability) => void;
    vi.mocked(capabilitiesApi.update).mockReturnValue(
      new Promise<Capability>((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    renderPage();
    await screen.findByText('browser');

    const toggle = screen.getByTestId('cap-toggle-browser') as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    expect(toggle.textContent).toContain('停用');

    const pop = await openToggleConfirm('停用');
    expect(within(pop).getByTestId('cap-toggle-source-browser').textContent).toContain(
      '内置（builtin）',
    );
    const ok = popconfirmOk(pop);
    fireEvent.click(ok);

    await waitFor(() => expect(capabilitiesApi.update).toHaveBeenCalledTimes(1));
    expect(capabilitiesApi.update).toHaveBeenCalledWith(CAP.id, { enabled: false });
    // 不乐观报喜：请求还没回来之前没有 success。
    expect(message.success).not.toHaveBeenCalled();
    // 真实 pending：行按钮 loading + disabled。
    await waitFor(() => {
      const btn = screen.getByTestId('cap-toggle-browser') as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
    });
    // 同拍再点确认键：ref 闸门 + loading 双保险，只发一发。
    fireEvent.click(ok);
    expect(capabilitiesApi.update).toHaveBeenCalledTimes(1);

    resolveUpdate({ ...CAP, enabled: false });
    await waitFor(() => expect(message.success).toHaveBeenCalled());
    await waitFor(() => expect(capabilitiesApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const btn = screen.getByTestId('cap-toggle-browser') as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
  });

  it('失败：toast + 行内 role=alert 可见，不报成功、不刷新列表；重试成功后清除', async () => {
    vi.mocked(capabilitiesApi.update)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ...CAP, enabled: false });
    renderPage();
    await screen.findByText('browser');

    const firstPop = await openToggleConfirm('停用');
    fireEvent.click(popconfirmOk(firstPop));

    await waitFor(() => expect(message.error).toHaveBeenCalled());
    expect(message.success).not.toHaveBeenCalled();
    const err = await screen.findByTestId('cap-toggle-error-browser');
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.textContent).toContain('boom');
    expect(capabilitiesApi.list).toHaveBeenCalledTimes(1);
    // 失败后不是假成功：状态文案不变（仍是「停用」），按钮可重试。
    const afterFail = screen.getByTestId('cap-toggle-browser') as HTMLButtonElement;
    expect(afterFail.disabled).toBe(false);
    expect(afterFail.textContent).toContain('停用');

    const secondPop = await openToggleConfirmFromTestId('cap-toggle-browser');
    fireEvent.click(popconfirmOk(secondPop));
    await waitFor(() => expect(capabilitiesApi.update).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(message.success).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('cap-toggle-error-browser')).toBeNull());
  });

  it('移动卡片同一套启停动作：失败同样在卡片里显示行内错误', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    vi.mocked(capabilitiesApi.update).mockRejectedValueOnce(new Error('mobile-boom'));
    renderPage();
    await screen.findByText('browser');

    fireEvent.click(screen.getByTestId('cap-mobile-toggle-browser'));
    const pop = await waitFor(() => {
      const el = openPopover();
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(popconfirmOk(pop));

    const err = await screen.findByTestId('cap-toggle-error-browser');
    expect(err.textContent).toContain('mobile-boom');
    expect((screen.getByTestId('cap-mobile-toggle-browser') as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});
