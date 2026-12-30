/**
 * R286-B: `/nodes` 节点管理页组件测试（内存替身）。
 *
 * 覆盖：列表渲染 / status 筛选 / 分页 / orphan 二次确认（取消与确认）/
 * revoke 二次确认（取消与确认）/ 错误 StateError + 重试 / 移动端卡片降级。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import NodeManagementPage from '../pages/NodeManagementPage';
import { nodesApi, type NodeItem } from '../api/nodes';
import { Modal as confirmModal } from '../utils/modal';

vi.mock('../api/nodes', () => ({
  nodesApi: {
    list: vi.fn(),
    markOrphaned: vi.fn(),
    revoke: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

// jsdom 无 ResizeObserver：antd Table/Select 挂载即用（同 R284 组件测试口径）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const mockedApi = vi.mocked(nodesApi, true);

function nodeFixture(overrides: Partial<NodeItem> & Pick<NodeItem, 'id' | 'status'>): NodeItem {
  return {
    deviceFingerprint: `fp-${overrides.id}`,
    ownerUserId: 1,
    capabilityProfile: 'personal',
    assetOwnership: 'personal',
    resourceLimits: {},
    approvedCommands: [],
    declaredCommands: [],
    pendingCommands: [],
    clientVersion: '1.4.0',
    lastHeartbeatAt: '2026-12-09T06:00:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-09T06:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  mockedApi.list.mockReset();
  mockedApi.markOrphaned.mockReset();
  mockedApi.revoke.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('NodeManagementPage', () => {
  it('渲染节点列表：status Tag、指纹、能力形态、归属、心跳、版本、执行器与操作列', async () => {
    mockedApi.list.mockResolvedValue([
      nodeFixture({
        id: 'n-online',
        status: 'online',
        deviceFingerprint: 'fp-online',
        executorId: '22222222-2222-4222-8222-222222222222',
      }),
      nodeFixture({ id: 'n-orphaned', status: 'orphaned', deviceFingerprint: 'fp-orphaned' }),
      nodeFixture({ id: 'n-revoked', status: 'revoked', deviceFingerprint: 'fp-revoked' }),
    ]);

    render(<NodeManagementPage />);

    await screen.findByText('fp-online');
    expect(screen.getByText('在线')).toBeTruthy();
    expect(screen.getByText('待回收')).toBeTruthy();
    expect(screen.getByText('已吊销')).toBeTruthy();
    expect(screen.getAllByText('个人').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('1.4.0').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('22222222-2222-4222-8222-222222222222')).toBeTruthy();

    const onlineRow = screen.getByText('fp-online').closest('tr')!;
    expect(within(onlineRow).getByRole('button', { name: /标记\s*orphaned/ })).toBeTruthy();

    const orphanedRow = screen.getByText('fp-orphaned').closest('tr')!;
    expect(within(orphanedRow).getByRole('button', { name: /吊\s*销/ })).toBeTruthy();

    const revokedRow = screen.getByText('fp-revoked').closest('tr')!;
    expect(within(revokedRow).queryByRole('button', { name: /标记|吊\s*销/ })).toBeNull();
  });

  it('status 筛选：选择「待回收」后只显示 orphaned 节点', async () => {
    mockedApi.list.mockResolvedValue([
      nodeFixture({ id: 'n-online', status: 'online', deviceFingerprint: 'fp-online' }),
      nodeFixture({ id: 'n-orphaned', status: 'orphaned', deviceFingerprint: 'fp-orphaned' }),
    ]);

    render(<NodeManagementPage />);
    await screen.findByText('fp-online');
    expect(screen.getByText('fp-orphaned')).toBeTruthy();

    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(
      await screen.findByText('待回收', { selector: '.ant-select-item-option-content' }),
    );

    await waitFor(() => {
      expect(screen.queryByText('fp-online')).toBeNull();
    });
    expect(screen.getByText('fp-orphaned')).toBeTruthy();
  });

  it('分页：25 个节点按 20 行/页分页，第 2 页显示第 21 个', async () => {
    mockedApi.list.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) =>
        nodeFixture({
          id: `n-${i + 1}`,
          status: 'offline',
          deviceFingerprint: `fp-${i + 1}`,
        }),
      ),
    );

    render(<NodeManagementPage />);
    await screen.findByText('fp-1');
    expect(screen.queryByText('fp-21')).toBeNull();

    const page2 = document.querySelector('.ant-pagination-item-2') as HTMLElement | null;
    expect(page2).toBeTruthy();
    fireEvent.click(page2!.querySelector('a') ?? page2!);

    await screen.findByText('fp-21');
    expect(screen.queryByText('fp-1')).toBeNull();
  });

  it('标记 orphaned：点取消不发请求；确认后调用 API 并刷新列表', async () => {
    const online = nodeFixture({ id: 'n1', status: 'online', deviceFingerprint: 'fp-orphan-me' });
    const orphaned = { ...online, status: 'orphaned' as const };
    mockedApi.list.mockResolvedValueOnce([online]).mockResolvedValueOnce([orphaned]);
    mockedApi.markOrphaned.mockResolvedValue(orphaned);
    const spy = vi.spyOn(confirmModal, 'confirm').mockImplementation(
      (() => ({ destroy: vi.fn(), update: vi.fn() })) as never,
    );

    render(<NodeManagementPage />);
    const row = (await screen.findByText('fp-orphan-me')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: /标记\s*orphaned/ }));

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].okButtonProps).toEqual({ danger: true });
    spy.mock.calls[0][0].onCancel?.();
    expect(mockedApi.markOrphaned).not.toHaveBeenCalled();

    // 真实弹窗只会 settle 一次；再次点击是新的确认实例（confirmDanger 单次 settle 契约）。
    fireEvent.click(within(row).getByRole('button', { name: /标记\s*orphaned/ }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    await act(async () => {
      await spy.mock.calls[1][0].onOk?.();
    });
    await waitFor(() => expect(mockedApi.markOrphaned).toHaveBeenCalledWith('n1'));

    await waitFor(() => {
      const updated = screen.getByText('fp-orphan-me').closest('tr')!;
      expect(updated.textContent).toContain('待回收');
      expect(within(updated).getByRole('button', { name: /吊\s*销/ })).toBeTruthy();
    });
  });

  it('吊销：点取消不发请求；确认后调用 revoke 并刷新为已吊销', async () => {
    const orphaned = nodeFixture({
      id: 'n2',
      status: 'orphaned',
      deviceFingerprint: 'fp-revoke-me',
    });
    const revoked = { ...orphaned, status: 'revoked' as const };
    mockedApi.list.mockResolvedValueOnce([orphaned]).mockResolvedValueOnce([revoked]);
    mockedApi.revoke.mockResolvedValue(revoked);
    const spy = vi.spyOn(confirmModal, 'confirm').mockImplementation(
      (() => ({ destroy: vi.fn(), update: vi.fn() })) as never,
    );

    render(<NodeManagementPage />);
    const row = (await screen.findByText('fp-revoke-me')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: /吊\s*销/ }));

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].okButtonProps).toEqual({ danger: true });
    spy.mock.calls[0][0].onCancel?.();
    expect(mockedApi.revoke).not.toHaveBeenCalled();

    // 取消与确认分属两个独立 confirm 实例，不复用已 settle 的弹窗。
    fireEvent.click(within(row).getByRole('button', { name: /吊\s*销/ }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    await act(async () => {
      await spy.mock.calls[1][0].onOk?.();
    });
    await waitFor(() => expect(mockedApi.revoke).toHaveBeenCalledWith('n2'));

    await waitFor(() => {
      const updated = screen.getByText('fp-revoke-me').closest('tr')!;
      expect(updated.textContent).toContain('已吊销');
      expect(within(updated).queryByRole('button', { name: /吊\s*销|标记/ })).toBeNull();
    });
  });

  it('加载失败展示 StateError，点击重试后恢复列表', async () => {
    mockedApi.list
      .mockRejectedValueOnce(new Error('nodes down'))
      .mockResolvedValueOnce([
        nodeFixture({ id: 'n1', status: 'online', deviceFingerprint: 'fp-after-retry' }),
      ]);

    render(<NodeManagementPage />);

    const errorBlock = await screen.findByTestId('state-error');
    fireEvent.click(
      Array.from(errorBlock.querySelectorAll('button')).find((b) =>
        /重\s*试/.test(b.textContent ?? ''),
      )!,
    );

    await screen.findByText('fp-after-retry');
    expect(mockedApi.list).toHaveBeenCalledTimes(2);
  });

  it('移动端（≤768px）表格结构降级为卡片列表，动作按钮保留', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q === '(max-width: 768px)',
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;

    try {
      mockedApi.list.mockResolvedValue([
        nodeFixture({ id: 'n1', status: 'online', deviceFingerprint: 'fp-mobile' }),
      ]);
      render(<NodeManagementPage />);

      await screen.findByText('fp-mobile');
      const cards = screen.getAllByTestId('nodes-mobile-card');
      expect(cards).toHaveLength(1);
      expect(document.querySelector('.ant-table')).toBeNull();
      expect(within(cards[0]!).getByRole('button', { name: /标记\s*orphaned/ })).toBeTruthy();
    } finally {
      window.matchMedia = original;
    }
  });
});
