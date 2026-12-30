/**
 * R107-U1: TaskListPage scroll position memory / anchor restore (level 2 jsdom).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskListPage from '../pages/TaskListPage';
import { tasksApi, type Task } from '../api/tasks';
import { useAuthStore } from '../store/auth';
import { setLanguage } from '../i18n';

vi.mock('../api/tasks', async () => {
  const actual = await vi.importActual<typeof import('../api/tasks')>('../api/tasks');
  return {
    ...actual,
    tasksApi: {
      list: vi.fn(), listAll: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(),
      trigger: vi.fn(), pause: vi.fn(), resume: vi.fn(),
      batchTrigger: vi.fn(), batchPause: vi.fn(), batchResume: vi.fn(), batchDelete: vi.fn(),
    },
  };
});
const api = vi.mocked(tasksApi, true);

const STORAGE_KEY = 'acf.list-scroll-anchor.v1:task-list';
const ROW_HEIGHT = 64;
const IDS = ['a', 'b', 'c'];
let topShift = 0;
const scrollTo = vi.fn();

const makeTask = (id: string): Task => ({
  id, name: `任务-${id}`, runtime: 'python', entrypoint: 'main.py',
  status: 'active', triggerType: 'cron', cronExpression: '0 2 * * *',
  maxRetry: 3, timeout: 300, priority: 2,
  createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-07T08:00:00Z',
});
const ITEMS = IDS.map(makeTask);

const originalRect = HTMLElement.prototype.getBoundingClientRect;
const originalMatchMedia = window.matchMedia;

beforeEach(async () => {
  await setLanguage('zh');
  topShift = 0;
  scrollTo.mockClear();
  sessionStorage.clear();
  cleanup();
  vi.clearAllMocks();
  Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 0 });
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  HTMLElement.prototype.getBoundingClientRect = function () {
    const id = this.getAttribute?.('data-row-key') || '';
    const idx = IDS.indexOf(id);
    if (idx >= 0) {
      const top = idx * ROW_HEIGHT + topShift;
      return { x: 0, y: top, top, left: 0, right: 0, bottom: top + ROW_HEIGHT,
        width: 800, height: ROW_HEIGHT, toJSON: () => ({}) } as DOMRect;
    }
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0,
      width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
  };
  api.list.mockReset().mockResolvedValue({ items: ITEMS, total: ITEMS.length, page: 1, pageSize: 20 } as never);
  api.listAll.mockReset().mockResolvedValue({ items: ITEMS, total: ITEMS.length, page: 1, pageSize: 100, totalPages: 1 } as never);
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks']}>
        <Routes>
          <Route path="/tasks" element={<TaskListPage />} />
          <Route path="/tasks/new" element={<div>new-mock</div>} />
          <Route path="/task-templates" element={<div>templates-mock</div>} />
          <Route path="/tasks/:id" element={<div>detail-mock</div>} />
          <Route path="/tasks/:id/edit" element={<div>edit-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('R107-U1 TaskListPage scroll anchor', () => {
  it('restores by anchor row after leaving and returning to the same query', async () => {
    const first = renderPage();
    await waitFor(() => expect(screen.getByText('任务-a')).toBeTruthy());
    Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 180 });
    fireEvent.scroll(window);
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    expect(stored?.anchorId).toBe('c');
    expect(stored?.anchorOffsetPx).toBe(52);
    first.unmount();

    // Return with shifted row tops (+32px): anchor-relative restore follows row c.
    topShift = 32;
    scrollTo.mockClear();
    Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 0 });
    renderPage();
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 212));
  });

  it('invalidates the stored anchor when the filter changes (no stale restore)', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('任务-a')).toBeTruthy());
    Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 180 });
    fireEvent.scroll(window);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('搜索任务名、描述'), { target: { value: '任务-c' } });
    await waitFor(() => expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull(), { timeout: 2000 });
    scrollTo.mockClear();
    Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 0 });
    cleanup();
    renderPage();
    await waitFor(() => expect(screen.getByText('任务-a')).toBeTruthy());
    expect(scrollTo).not.toHaveBeenCalled();
  });
});