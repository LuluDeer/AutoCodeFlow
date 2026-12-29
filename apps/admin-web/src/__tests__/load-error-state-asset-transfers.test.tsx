/**
 * 资产移交页：首次加载失败时不得只弹 toast 后留下空表，必须在表格区域渲染
 * 页内错误占位（可读错误文案 + 重试按钮）；点击重试重新请求并恢复数据。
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

const pendingRow: AssetTransferReport = {
  id: 'r1111111-1111-4111-8111-111111111111',
  fromUserId: 101,
  toUserId: 102,
  initiatorId: 101,
  status: 'pending_confirmation',
  reason: '转岗交接',
  items: [{ kind: 'kb_doc', count: 1, ids: ['kb-1'], labels: ['操作手册'] }],
  resultSummary: null,
  confirmedBy: null,
  confirmedAt: null,
  createdAt: '2026-12-24T01:00:00Z',
  updatedAt: '2026-12-24T01:00:00Z',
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

beforeEach(() => {
  vi.clearAllMocks();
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
  ]);
});

afterEach(() => {
  cleanup();
});

describe('AssetTransfersPage 加载失败错误态', () => {
  it('加载失败 → 渲染错误占位与重试；重试成功后恢复表格并清掉错误态', async () => {
    let fail = true;
    mockedApi.list.mockImplementation(async ({ role }) => {
      if (fail) throw new Error('Request failed with status code 502');
      const items = role === 'to' ? [pendingRow] : [pendingRow];
      return {
        items,
        list: items,
        total: items.length,
        page: 1,
        pageSize: 100,
        totalPages: 1,
      };
    });

    page();

    const alert = await screen.findByTestId('state-error');
    expect(alert.textContent).toContain('加载失败');
    expect(alert.textContent).toContain('502');
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy();
    // 错误态替代表格：不能把读取失败伪装成「暂无可待确认的移交」
    expect(screen.queryByText('暂无可待确认的移交')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));

    await screen.findByText('alice');
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeTruthy();
    await waitFor(() => expect(mockedApi.list).toHaveBeenCalledTimes(4));
  });
});
