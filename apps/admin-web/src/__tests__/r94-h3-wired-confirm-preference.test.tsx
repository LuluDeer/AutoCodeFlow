/**
 * R94-H3: wired "do not ask again" preference on UserManagementPage disable confirm.
 * Unknown/corrupt preference -> still ask; only complete snapshot offers the checkbox;
 * write failure surfaces a toast (never silent).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import UserManagementPage from '../pages/UserManagementPage';
import { usersApi } from '../api/users';
import type { User } from '../api/users';
import { useAuthStore } from '../store/auth';
import { CONFIRM_PREFERENCE_KEY } from '../utils/confirmPreference';
import { message } from '../utils/toast';

vi.mock('../api/users', () => ({
  usersApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
const mockedUsers = vi.mocked(usersApi, true);
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeUser = (over: Partial<User> & { isActive?: boolean }): User & { isActive?: boolean } => ({
  id: 1, username: 'alice', email: 'alice@example.com', role: 'admin',
  createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-01T08:00:00Z',
  ...over,
});
const usersFixture = [
  makeUser({ id: 1, username: 'alice', role: 'admin', isActive: true }),
  makeUser({ id: 2, username: 'bob', email: 'bob@corp.io', role: 'user', isActive: true }),
  makeUser({ id: 3, username: 'carol', email: '', role: 'user', isActive: false }),
];

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/users']}>
        <UserManagementPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const rowSwitch = (row: HTMLElement): HTMLButtonElement =>
  row.querySelector('button[role="switch"]') as HTMLButtonElement;

async function clickModalOk(titleText: string) {
  const anchors = await screen.findAllByText(titleText);
  const layer = (anchors[0].closest('.ant-modal-confirm') ?? document.body) as HTMLElement;
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  fireEvent.click(btns[btns.length - 1]);
}

beforeEach(() => {
  window.localStorage.clear();
  useAuthStore.setState({ user: null });
  vi.mocked(message.error).mockReset();
  mockedUsers.list.mockReset().mockResolvedValue({
    items: usersFixture, list: usersFixture, total: 3, page: 1, pageSize: 20,
  } as never);
  mockedUsers.update.mockReset().mockResolvedValue(makeUser({}) as never);
  mockedUsers.create.mockReset();
  mockedUsers.remove.mockReset();
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('UserManagementPage wired disable preference', () => {
  it('offers dont-ask checkbox and skips the second confirmation once remembered', async () => {
    renderPage();
    await screen.findByText('alice');
    const bobRow = screen.getByText('bob').closest('tr') as HTMLElement;
    fireEvent.click(rowSwitch(bobRow));
    await screen.findAllByText('确认禁用');
    const box = screen.getByTestId('confirm-dont-ask-again') as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await clickModalOk('确认禁用');
    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalledWith(2, { isActive: false });
    });

    // jsdom does not finish the antd zoom-out animation; clear the stale holder
    // so the next assertion checks only a freshly opened confirm modal.
    Modal.destroyAll();
    document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
    // Second disable should bypass the confirm modal entirely.
    const aliceRow = screen.getByText('alice').closest('tr') as HTMLElement;
    fireEvent.click(rowSwitch(aliceRow));
    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalledWith(1, { isActive: false });
    });
    expect(screen.queryByTestId('confirm-dont-ask-again')).toBeNull();
  });

  it('surfaces a toast when the preference write fails and still disables', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string) => {
      if (key === CONFIRM_PREFERENCE_KEY) throw new Error("quota");
    });
    renderPage();
    await screen.findByText('alice');
    const bobRow = screen.getByText('bob').closest('tr') as HTMLElement;
    fireEvent.click(rowSwitch(bobRow));
    await screen.findAllByText('确认禁用');
    fireEvent.click(screen.getByTestId('confirm-dont-ask-again'));
    await clickModalOk('确认禁用');
    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalledWith(2, { isActive: false });
    });
    expect(vi.mocked(message.error)).toHaveBeenCalledWith(
      expect.stringContaining('偏好'),
    );
  });

  it('corrupt preference snapshot still asks without offering the checkbox', async () => {
    window.localStorage.setItem(CONFIRM_PREFERENCE_KEY, '{broken');
    renderPage();
    await screen.findByText('alice');
    const bobRow = screen.getByText('bob').closest('tr') as HTMLElement;
    fireEvent.click(rowSwitch(bobRow));
    await screen.findAllByText('确认禁用');
    expect(screen.queryByTestId('confirm-dont-ask-again')).toBeNull();
    await clickModalOk('确认禁用');
    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalledWith(2, { isActive: false });
    });
  });
});
