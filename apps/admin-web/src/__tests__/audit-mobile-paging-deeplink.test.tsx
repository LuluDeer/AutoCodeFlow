/**
 * 审计日志移动端专项：375px 卡片列表的 OFFSET 分页与 SOP 深链。
 * HTTP 边界 mock 在 api/client（内存替身，不触网）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AuditLogPage from '../pages/audit';
import { client } from '../api/client';

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const mockedClient = vi.mocked(client, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/** 375px：useIsMobile 的 (max-width: 768px) 命中，桌面断点不命中。 */
function useMobileViewport() {
  window.matchMedia = ((query: string) => ({
    matches: query === '(max-width: 768px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeLog = (over: Record<string, unknown>) => ({
  id: 1,
  action: 'task.create',
  resource: 'task',
  resourceId: 'res-0001',
  userId: 1,
  username: 'root',
  ip: '10.0.0.1',
  result: 'success',
  createdAt: '2026-09-07T10:00:00Z',
  ...over,
});

function renderPage(path = '/audit') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <AuditLogPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const findBtn = (label: string): HTMLButtonElement =>
  (Array.from(document.querySelectorAll('button')) as HTMLButtonElement[]).find((b) =>
    (b.textContent ?? '').replace(/\s/g, '').includes(label),
  ) as HTMLButtonElement;

/** 最近一次 /audit 列表请求的 page 参数。 */
function lastPageParam(): string | null {
  const calls = mockedClient.get.mock.calls.filter(([url]) => String(url).startsWith('/audit?'));
  const url = String(calls[calls.length - 1]?.[0] ?? '');
  return new URL(url, 'http://localhost').searchParams.get('page');
}

beforeEach(() => {
  useMobileViewport();
  mockedClient.get.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('审计日志移动端', () => {
  it('默认折叠，保留未应用的草稿；回车应用后收起并恢复焦点，重置只看已应用条件', async () => {
    mockedClient.get.mockResolvedValue({ data: [makeLog({})], total: 1 });
    renderPage();
    await screen.findByText('创建任务');
    const toggle = findBtn('筛选');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('textbox', { name: '操作人' })).toBeNull();
    fireEvent.click(toggle);
    const input = screen.getByRole('textbox', { name: '操作人' });
    fireEvent.change(input, { target: { value: 'alice' } });
    fireEvent.click(toggle);
    expect(screen.getByText('有未应用的更改')).toBeTruthy();
    expect(findBtn('重置')).toBeUndefined();
    fireEvent.click(toggle);
    input.focus();
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole('button', { name: '移除筛选：操作人: alice' })).toBeTruthy();
    fireEvent.click(findBtn('重置'));
    expect(screen.queryByText('有未应用的更改')).toBeNull();
    expect((input as HTMLInputElement).value).toBe('');
  });

  it('深链条件折叠时可见；移除只提交已应用条件，不意外应用其它草稿', async () => {
    mockedClient.get.mockResolvedValue({ data: [makeLog({})], total: 1 });
    renderPage('/audit?resource=task');
    await screen.findByText('创建任务');
    const chip = screen.getByRole('button', { name: '移除筛选：资源类型: task' });
    fireEvent.click(findBtn('筛选'));
    const input = screen.getByRole('textbox', { name: '操作人' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'draft' } });
    fireEvent.click(chip);
    const urls = () => mockedClient.get.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith('/audit?'));
    await waitFor(() => expect(urls()).toHaveLength(2));
    expect(urls()[0]).toContain('resource=task');
    expect(urls()[1]).not.toMatch(/resource=|username=/);
    expect(input.value).toBe('draft');
    fireEvent.click(findBtn('撤销更改'));
    expect(input.value).toBe('');
    expect(urls()).toHaveLength(2);
  });

  it('375px 默认 OFFSET 模式显示下一页，点击后 page=2 且卡片内容变化', async () => {
    mockedClient.get.mockImplementation((async (url: unknown) => {
      const u = new URL(String(url), 'http://localhost');
      if (u.pathname === '/audit/actions') return { actions: [] };
      const page = Number(u.searchParams.get('page') ?? '1');
      return {
        data: [
          makeLog({
            id: page,
            resourceId: page === 1 ? 'page-one-0001' : 'page-two-0001',
          }),
        ],
        total: 40,
      };
    }) as never);

    renderPage();

    expect(await screen.findByText(/page-one/)).toBeTruthy();
    const next = await waitFor(() => {
      const btn = findBtn('下一页');
      expect(btn).toBeTruthy();
      expect(btn.disabled).toBe(false);
      return btn;
    });

    fireEvent.click(next);

    expect(await screen.findByText(/page-two/)).toBeTruthy();
    await waitFor(() => expect(lastPageParam()).toBe('2'));
  });

  it('sop_assignment 卡片深链从 detail.sopId 生成 /sops?sop=<id>', async () => {
    mockedClient.get.mockImplementation((async (url: unknown) => {
      const u = new URL(String(url), 'http://localhost');
      if (u.pathname === '/audit/actions') return { actions: [] };
      return {
        data: [
          makeLog({
            id: 1,
            resource: 'sop_assignment',
            resourceId: 'asg-1',
            detail: { sopId: 'sop-42' },
          }),
        ],
        total: 1,
      };
    }) as never);

    renderPage();

    const link = await screen.findByRole('link', { name: 'asg-1…' });
    expect(link.getAttribute('href')).toBe('/sops?sop=sop-42');
  });
});
