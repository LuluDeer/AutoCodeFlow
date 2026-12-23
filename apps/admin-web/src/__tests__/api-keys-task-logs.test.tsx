import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ApiKeysSettings from '../pages/settings/ApiKeysSettings';
import { apiKeysApi, ApiKeyView } from '../api/api-keys';

/**
 * E-01（D-35）：ApiKeysSettings 的 task:logs 扩展域入口。
 *
 * 钉三件事：
 *  1. readonly / trigger 展示 task:logs 勾选，manage 不展示冗余勾选但给出说明；
 *  2. 提交 payload 用空格 join 选中词（task:trigger task:logs），未勾选不传；
 *  3. task:trigger 仍只在 scope=trigger 时展示（不回归 A-14）。
 */

vi.mock('../api/api-keys', () => ({
  apiKeysApi: {
    list: vi.fn(),
    create: vi.fn(),
    revoke: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom',
    );
  return {
    ...actual,
    Link: (p: { to: string; children: React.ReactNode }) => (
      <a href={p.to}>{p.children}</a>
    ),
  };
});

const mocked = vi.mocked(apiKeysApi);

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

const keyRow = (over: Partial<ApiKeyView> = {}): ApiKeyView => ({
  id: 1,
  name: 'ci-deploy',
  keyPrefix: 'acf_dead',
  scope: 'trigger',
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: '2026-09-08T00:00:00Z',
  ...over,
  principalKind: over.principalKind ?? 'user',
  agentRef: over.agentRef ?? null,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ApiKeysSettings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openModal() {
  renderPage();
  fireEvent.click(await screen.findByTestId('apikey-create'));
  fireEvent.change(screen.getByPlaceholderText('如 ci-deploy'), {
    target: { value: 'ci-key' },
  });
}

async function selectScope(label: string) {
  const combobox = await screen.findByRole('combobox');
  fireEvent.mouseDown(combobox);
  fireEvent.click(await screen.findByText(label));
}

async function submit() {
  fireEvent.click(screen.getByText('创 建'));
  await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
  return mocked.create.mock.calls[0][0] as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.list.mockResolvedValue([keyRow()]);
  mocked.create.mockResolvedValue({
    ...keyRow({ id: 3 }),
    plaintext: 'acf_' + 'ab'.repeat(32),
  });
});

describe('E-01 task:logs 扩展域勾选', () => {
  it('默认 readonly：展示 task:logs、隐藏 task:trigger；勾选后 payload scopes="task:logs"', async () => {
    await openModal();

    expect(screen.queryByTestId('apikey-task-trigger')).toBeNull();
    expect(screen.getByTestId('apikey-task-logs')).toBeTruthy();

    fireEvent.click(screen.getByTestId('apikey-task-logs'));
    const payload = await submit();
    expect(payload).toMatchObject({
      name: 'ci-key',
      scope: 'readonly',
      scopes: 'task:logs',
    });
  });

  it('readonly 未勾选 → payload 不含 scopes', async () => {
    await openModal();
    const payload = await submit();
    expect(payload).toMatchObject({ name: 'ci-key', scope: 'readonly' });
    expect('scopes' in payload && payload.scopes).toBeFalsy();
  });

  it('trigger：两个勾选都展示；同时勾选 → 空格 join "task:trigger task:logs"', async () => {
    await openModal();
    await selectScope('只读 + 任务触发（CI/CD 推荐）');
    await waitFor(() =>
      expect(screen.getByTestId('apikey-task-trigger')).toBeTruthy(),
    );
    expect(screen.getByTestId('apikey-task-logs')).toBeTruthy();

    fireEvent.click(screen.getByTestId('apikey-task-trigger'));
    fireEvent.click(screen.getByTestId('apikey-task-logs'));
    const payload = await submit();
    expect(payload).toMatchObject({
      name: 'ci-key',
      scope: 'trigger',
      scopes: 'task:trigger task:logs',
    });
  });

  it('trigger 只勾 task:logs → payload 仅 "task:logs"', async () => {
    await openModal();
    await selectScope('只读 + 任务触发（CI/CD 推荐）');
    await waitFor(() =>
      expect(screen.getByTestId('apikey-task-logs')).toBeTruthy(),
    );

    fireEvent.click(screen.getByTestId('apikey-task-logs'));
    const payload = await submit();
    expect(payload).toMatchObject({
      name: 'ci-key',
      scope: 'trigger',
      scopes: 'task:logs',
    });
  });

  it('manage：不展示两个勾选，显示「可直接读取」说明；payload 不含 scopes', async () => {
    await openModal();
    await selectScope('完全（凭证管理除外）');
    await waitFor(() =>
      expect(screen.getByTestId('apikey-manage-logs-note')).toBeTruthy(),
    );

    expect(screen.queryByTestId('apikey-task-trigger')).toBeNull();
    expect(screen.queryByTestId('apikey-task-logs')).toBeNull();

    const payload = await submit();
    expect(payload).toMatchObject({ name: 'ci-key', scope: 'manage' });
    expect('scopes' in payload && payload.scopes).toBeFalsy();
  });
});
