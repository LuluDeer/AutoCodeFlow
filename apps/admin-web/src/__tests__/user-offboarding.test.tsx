/**
 * R346 员工离职治理 v1（契约 §2.2 B）组件/页面单测。
 *
 * 验收口径（第 2 级：组件/页面 + 内存替身）：
 *  · 弹窗影响说明（5 条）+ reason 可选且 maxLength=200；
 *  · 提交 payload：reason trim 后上送、空白不传；
 *  · 成功 toast 含 grantsRevoked/nodesOrphaned/threadsClosed 计数并刷新用户列表；
 *  · 失败 showApiError 且弹窗不关闭；
 *  · 自己那行 / 已禁用行入口禁用；
 *  · 页面操作列入口出现且可点击（桌面行 + 移动卡片功能对等）；
 *  · 列表重取/页面重渲染时弹窗不丢（D 首跑真栈回归：fixed-right 单元格重挂载）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
  act,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import UserOffboardingModal, {
  UserOffboardingTrigger,
} from '../components/users/UserOffboardingModal';
import UserManagementPage from '../pages/UserManagementPage';
import { usersApi, type User } from '../api/users';
import { message } from '../utils/toast';
import { useAuthStore } from '../store/auth';

vi.mock('../api/users', () => ({
  usersApi: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    offboard: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const mockedUsers = vi.mocked(usersApi, true);
const mockedMessage = vi.mocked(message, true);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/** 桌面/移动分支：仅 `(max-width: 768px)` 命中移动端。 */
function stubMatchMedia(isMobile: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: isMobile && q.includes('max-width: 768px'),
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeUser = (over: Partial<User> & { isActive?: boolean }): User => ({
  id: 1,
  username: 'alice',
  email: 'alice@example.com',
  role: 'user',
  createdAt: '2026-09-01T08:00:00Z',
  updatedAt: '2026-09-01T08:00:00Z',
  ...over,
});

const BOB = makeUser({
  id: 2,
  username: 'bob',
  email: 'bob@corp.io',
  role: 'user',
  isActive: true,
});

const OFFBOARD_RESULT = {
  userId: 2,
  deactivated: true,
  grantsRevoked: 2,
  nodesOrphaned: 1,
  threadsClosed: 3,
};

function renderModal(user: User = BOB) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
  const onClose = vi.fn();
  const view = render(
    <QueryClientProvider client={qc}>
      <UserOffboardingModal user={user} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { ...view, qc, invalidateSpy, onClose };
}

beforeEach(() => {
  stubMatchMedia(false);
  vi.clearAllMocks();
  mockedUsers.offboard.mockReset();
  useAuthStore.setState({ user: null });
});

afterEach(() => {
  cleanup();
});

describe('UserOffboardingModal 影响说明与 reason', () => {
  it('弹窗展示账号停用/会话失效/授权撤销/节点转待处置/线程关闭五项影响', async () => {
    renderModal();
    expect(await screen.findByText(/离职处理 — bob/)).toBeTruthy();

    expect(screen.getByText(/「bob」将立即停用/)).toBeTruthy();
    expect(screen.getByText('账号立即停用')).toBeTruthy();
    expect(screen.getByText('在途登录会话与 API-Key 立即失效')).toBeTruthy();
    expect(screen.getByText('撤销全部员工授权')).toBeTruthy();
    expect(screen.getByText('个人节点转待处置（orphaned）')).toBeTruthy();
    expect(screen.getByText('关闭在途员工线程')).toBeTruthy();
    const reason = screen.getByPlaceholderText('填写离职原因，最多 200 字');
    expect(reason.getAttribute('maxlength')).toBe('200');
  });

  it('reason trim 后作为 payload 上送', async () => {
    mockedUsers.offboard.mockResolvedValue(OFFBOARD_RESULT);
    const { invalidateSpy, onClose } = renderModal();

    fireEvent.change(screen.getByPlaceholderText('填写离职原因，最多 200 字'), {
      target: { value: '  个人原因  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认离职' }));

    await waitFor(() => {
      expect(mockedUsers.offboard).toHaveBeenCalledWith(2, { reason: '个人原因' });
    });
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['users'] });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('reason 为空白时只传 userId（不传空 reason）', async () => {
    mockedUsers.offboard.mockResolvedValue({
      ...OFFBOARD_RESULT,
      grantsRevoked: 0,
      nodesOrphaned: 0,
      threadsClosed: 0,
    });
    renderModal();

    fireEvent.change(screen.getByPlaceholderText('填写离职原因，最多 200 字'), {
      target: { value: '   ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认离职' }));

    await waitFor(() => {
      expect(mockedUsers.offboard).toHaveBeenCalledTimes(1);
    });
    expect(mockedUsers.offboard.mock.calls[0]).toEqual([2]);
  });
});

describe('UserOffboardingModal 成功/失败处理', () => {
  it('成功 toast 含三类计数并关闭弹窗', async () => {
    mockedUsers.offboard.mockResolvedValue(OFFBOARD_RESULT);
    const { onClose } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: '确认离职' }));

    await waitFor(() => {
      expect(mockedMessage.success).toHaveBeenCalledTimes(1);
    });
    const toast = String(mockedMessage.success.mock.calls[0][0]);
    expect(toast).toContain('已对「bob」执行离职处理');
    expect(toast).toContain('回收员工授权 2 项');
    expect(toast).toContain('个人节点转待处置 1 个');
    expect(toast).toContain('关闭员工线程 3 个');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('失败走 showApiError（错误 toast）且弹窗不关闭', async () => {
    mockedUsers.offboard.mockRejectedValue(new Error('用户不存在'));
    const { onClose } = renderModal();

    fireEvent.change(screen.getByPlaceholderText('填写离职原因，最多 200 字'), {
      target: { value: '保留现场' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认离职' }));

    await waitFor(() => {
      expect(mockedMessage.error).toHaveBeenCalledWith('用户不存在');
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/离职处理 — bob/)).toBeTruthy();
    expect(screen.getByPlaceholderText('填写离职原因，最多 200 字')).toBeTruthy();
  });
});

describe('UserOffboardingTrigger 入口可用性', () => {
  it('自己那行入口禁用，点击不会触发打开', async () => {
    const onClick = vi.fn();
    render(
      <UserOffboardingTrigger
        user={makeUser({ id: 9, username: 'self', isActive: true })}
        isSelf
        onClick={onClick}
      />,
    );
    const trigger = screen.getByRole('button', { name: '离职处理' }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    fireEvent.click(trigger);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('已禁用行入口禁用', async () => {
    const onClick = vi.fn();
    render(
      <UserOffboardingTrigger
        user={makeUser({ id: 3, username: 'carol', isActive: false })}
        isSelf={false}
        onClick={onClick}
      />,
    );
    const trigger = screen.getByRole('button', { name: '离职处理' }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    fireEvent.click(trigger);
    expect(onClick).not.toHaveBeenCalled();
  });
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/users']}>
        <UserManagementPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, qc };
}

const usersFixture = [
  makeUser({ id: 1, username: 'alice', role: 'admin', isActive: true }),
  BOB,
  makeUser({ id: 3, username: 'carol', email: '', role: 'user', isActive: false }),
];

describe('UserManagementPage 离职入口接线', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: { id: 1, username: 'alice', role: 'admin' } });
    mockedUsers.list.mockReset().mockResolvedValue({
      items: usersFixture,
      list: usersFixture,
      total: 3,
      page: 1,
      pageSize: 20,
    });
  });

  it('桌面行出现「离职处理」入口，点击可打开弹窗；自己/已禁用行禁用', async () => {
    renderPage();
    await screen.findByText('bob');

    const bobRow = screen.getByText('bob').closest('tr') as HTMLElement;
    const bobTrigger = within(bobRow).getByRole('button', { name: '离职处理' });
    expect((bobTrigger as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(bobTrigger);
    const item = await screen.findByRole('menuitem', { name: '离职处理' });
    fireEvent.click(item);
    expect(await screen.findByText('离职处理 — bob')).toBeTruthy();

    const aliceRow = screen.getByText('alice').closest('tr') as HTMLElement;
    expect(
      (within(aliceRow).getByRole('button', { name: '离职处理' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const carolRow = screen.getByText('carol').closest('tr') as HTMLElement;
    expect(
      (within(carolRow).getByRole('button', { name: '离职处理' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('列表重取/页面重渲染后弹窗仍保持打开（fixed-right 行重挂载回归）', async () => {
    const { qc } = renderPage();
    await screen.findByText('bob');

    const bobRow = screen.getByText('bob').closest('tr') as HTMLElement;
    fireEvent.click(within(bobRow).getByRole('button', { name: '离职处理' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '离职处理' }));
    expect(await screen.findByText('离职处理 — bob')).toBeTruthy();

    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['users'] });
    });
    await waitFor(() => expect(mockedUsers.list).toHaveBeenCalledTimes(2));
    expect(screen.getByText('离职处理 — bob')).toBeTruthy();
  });

  it('移动卡片同样渲染入口（功能对等）', async () => {
    stubMatchMedia(true);
    renderPage();
    await screen.findByText('bob');

    const card = screen.getByText('bob').closest('.ant-card') as HTMLElement;
    expect(within(card).getByRole('button', { name: '离职处理' })).toBeTruthy();
  });
});
