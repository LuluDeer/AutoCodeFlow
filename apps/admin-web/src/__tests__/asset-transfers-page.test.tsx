/**
 * W4-4：资产移交页面组件测试。
 *
 * mock `api/assetTransfers` 与 `api/users`：
 *  - 待我确认列表渲染 + 确认按钮调 confirm；
 *  - 发起流程：打开弹窗 → 预览资产 → 选择接收人 → 发起调 create；
 *  - 移交记录 Tab 状态渲染。
 * 本文件是切片 W4-4 独占测试，不改既有测试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import AssetTransfersPage from '../pages/asset-transfers/AssetTransfersPage';
import { assetTransfersApi, type AssetTransferReport } from '../api/assetTransfers';
import { usersApi } from '../api/users';
import assetTransfersZh from '../locales/groups/assetTransfers.zh';
import { useAuthStore } from '../store/auth';

vi.mock('../api/assetTransfers', () => ({
  assetTransfersApi: {
    preview: vi.fn(),
    create: vi.fn(),
    confirm: vi.fn(),
    reject: vi.fn(),
    cancel: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
  },
}));

vi.mock('../api/users', () => ({
  usersApi: {
    listAll: vi.fn(),
  },
}));

const mockedApi = vi.mocked(assetTransfersApi);
const mockedUsers = vi.mocked(usersApi);

// jsdom 缺口 polyfill（既有先例）：antd Table / Tabs / Modal 需要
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

const pendingRow: AssetTransferReport = {
  id: 'r1111111-1111-4111-8111-111111111111',
  fromUserId: 101,
  toUserId: 102,
  initiatorId: 101,
  status: 'pending_confirmation',
  reason: '转岗交接',
  items: [
    { kind: 'kb_doc', count: 1, ids: ['kb-1'], labels: ['操作手册'] },
    { kind: 'sop', count: 2, ids: ['sop-1', 'sop-2'], labels: ['巡检 SOP', '备份 SOP'] },
  ],
  resultSummary: null,
  confirmedBy: null,
  confirmedAt: null,
  createdAt: '2026-12-24T01:00:00Z',
  updatedAt: '2026-12-24T01:00:00Z',
};

const confirmedRow: AssetTransferReport = {
  ...pendingRow,
  id: 'r2222222-2222-4111-8111-222222222222',
  status: 'confirmed',
  resultSummary: [
    { kind: 'kb_doc', count: 1, ids: ['kb-1'], affected: 1 },
    { kind: 'sop', count: 2, ids: ['sop-1', 'sop-2'], affected: 2 },
  ],
};

function page() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AssetTransfersPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function confirmDialog(titleText: string) {
  await waitFor(() => {
    expect(screen.queryAllByText(titleText).length).toBeGreaterThanOrEqual(1);
  });
  const holders = Array.from(
    document.body.querySelectorAll('.ant-modal-confirm, .ant-popover'),
  ) as HTMLElement[];
  const layer = holders.length > 0 ? holders[holders.length - 1] : document.body;
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  const okBtn = btns[btns.length - 1];
  expect(okBtn).toBeTruthy();
  await act(async () => {
    fireEvent.click(okBtn);
  });
}

describe('W4-4 AssetTransfersPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', assetTransfersZh, true, true);
    act(() => {
      i18n.changeLanguage('zh');
    });
    useAuthStore.setState({ user: { id: 102, username: 'bob', role: 'user' } });
    mockedUsers.listAll.mockResolvedValue([
      {
        id: 101,
        username: 'alice',
        email: 'a@x.local',
        role: 'user',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 102,
        username: 'bob',
        email: 'b@x.local',
        role: 'user',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
  });

  afterEach(() => {
    cleanup();
  });

  it('待我确认：渲染待确认单，确认按钮调 confirm 接口', async () => {
    mockedApi.list.mockImplementation(async ({ role }) => ({
      list: role === 'to' ? [pendingRow] : [confirmedRow],
      items: role === 'to' ? [pendingRow] : [confirmedRow],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    }));
    mockedApi.confirm.mockResolvedValue({ ...pendingRow, status: 'confirmed' });

    page();

    await screen.findByText('alice');
    expect(screen.getByText(/操作手册/)).toBeTruthy();
    expect(screen.getByText(/巡检 SOP/)).toBeTruthy();

    const confirmBtn = screen.getByText('确认接收');
    fireEvent.click(confirmBtn);
    await confirmDialog(i18n.t('assetTransfers.confirm.popconfirm'));

    await waitFor(() => {
      expect(mockedApi.confirm).toHaveBeenCalledWith(pendingRow.id);
    });
  });

  it('移交记录：渲染已确认状态与实际过户条数', async () => {
    mockedApi.list.mockImplementation(async ({ role }) => ({
      list: role === 'to' ? [pendingRow] : [confirmedRow],
      items: role === 'to' ? [pendingRow] : [confirmedRow],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    }));

    page();
    await screen.findByText('alice');

    fireEvent.click(screen.getByText('移交记录'));
    await screen.findByText('已确认');
    expect(screen.getByText('过户 1 项')).toBeTruthy();
    expect(screen.getByText('过户 2 项')).toBeTruthy();
  });

  it('发起流程：预览资产后选择接收人并调 create', async () => {
    mockedApi.list.mockResolvedValue({
      list: [],
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    });
    mockedApi.preview.mockResolvedValue({
      items: [{ kind: 'kb_doc', count: 1, ids: ['kb-1'], labels: ['操作手册'] }],
    });
    mockedApi.create.mockResolvedValue(pendingRow);

    page();
    await waitFor(() => expect(mockedUsers.listAll).toHaveBeenCalled());

    fireEvent.click(screen.getByText('发起移交'));
    await screen.findByText('发起资产移交');

    fireEvent.click(screen.getByText('预览资产'));
    await screen.findByText(/操作手册/);

    // 选择接收人 alice（第二个 Select）
    const selects = document.body.querySelectorAll('.ant-select');
    expect(selects.length).toBe(2);
    await act(async () => {
      fireEvent.mouseDown(selects[1]!);
    });
    await screen.findByText('alice');
    await act(async () => {
      fireEvent.click(screen.getByText('alice'));
    });

    const modal = document.body.querySelector('.ant-modal') as HTMLElement;
    const submitBtn = Array.from(modal.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '发起移交',
    ) as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(mockedApi.create).toHaveBeenCalledWith({
        fromUserId: 102,
        toUserId: 101,
        reason: undefined,
      });
    });
  });
});
