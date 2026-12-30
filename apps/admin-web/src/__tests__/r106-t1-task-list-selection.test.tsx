/**
 * R106-T1: TaskListPage selection wiring onto lib/list-selection.ts.
 * Covers shift range, additive toggle, across select-all filtered, header all/none,
 * and mixed narrowing partial count via the controller hook.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskListPage from '../pages/TaskListPage';
import { useTaskListSelection } from '../pages/task-list/useTaskListSelection';
import { tasksApi, type Task } from '../api/tasks';
import { useAuthStore } from '../store/auth';
import i18n, { setLanguage } from '../i18n';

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

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
function mockMatchMedia(matches: boolean) {
  window.matchMedia = ((q: string) => ({
    matches, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeTask = (over: Partial<Task> = {}): Task => ({
  id: 't-1', name: '备份任务', runtime: 'python', entrypoint: 'main.py',
  status: 'active', triggerType: 'cron', cronExpression: '0 2 * * *',
  maxRetry: 3, timeout: 300, priority: 2,
  createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-07T08:00:00Z',
  ...over,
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

const boxes = () => document.body.querySelectorAll('.ant-table-row .ant-checkbox-input');
const barText = () => {
  const span = screen.getByText('取消选择');
  return ((span.parentElement?.parentElement ?? span) as HTMLElement).textContent ?? '';
};
const findBtn = (text: string): HTMLButtonElement | null =>
  (Array.from(document.body.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').includes(text),
  ) ?? null;

async function batchPopconfirm(actionKey: string, count: number, confirm: boolean) {
  const title = i18n.t(actionKey, { count });
  const anchor = await screen.findByText(title);
  const layer = (anchor.closest('.ant-popover') ?? document.body) as HTMLElement;
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  await act(async () => { fireEvent.click(btns[confirm ? btns.length - 1 : 0]); });
}

beforeEach(async () => {
  await setLanguage('zh');
  cleanup();
  vi.clearAllMocks();
  mockMatchMedia(false);
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  const items = ['a', 'b', 'c', 'd', 'e'].map((id) => makeTask({ id, name: `任务-${id}` }));
  api.list.mockResolvedValue({ items: items.slice(0, 3), total: 5, page: 1, pageSize: 20 } as never);
  api.listAll.mockResolvedValue({ items, total: 5, page: 1, pageSize: 100, totalPages: 1 } as never);
  api.batchPause.mockResolvedValue(items.map((t) => ({ id: t.id })) as never);
  api.batchTrigger.mockResolvedValue(items.map((t) => ({ id: t.id })) as never);
});
afterEach(() => cleanup());

describe('R106-T1 TaskListPage selection wiring', () => {
  it('shift-click selects the inclusive range from the anchor', async () => {
    renderPage();
    await screen.findAllByText('任务-a');
    await act(async () => { fireEvent.click(boxes()[0]); });
    await waitFor(() => expect(barText()).toContain('已选 1 项'));
    await act(async () => { fireEvent.click(boxes()[2], { shiftKey: true }); });
    await waitFor(() => expect(barText()).toContain('已选 3 项'));
    await act(async () => { fireEvent.click(findBtn('取消选择')!); });
    await waitFor(() => expect(screen.queryByText('取消选择')).toBeNull());
    await act(async () => { fireEvent.click(boxes()[2]); });
    await waitFor(() => expect(barText()).toContain('已选 1 项'));
    await act(async () => { fireEvent.click(boxes()[0], { shiftKey: true }); });
    await waitFor(() => expect(barText()).toContain('已选 3 项'));
  });

  it('plain and ctrl clicks toggle rows additively', async () => {
    renderPage();
    await screen.findAllByText('任务-a');
    await act(async () => { fireEvent.click(boxes()[0]); });
    await act(async () => { fireEvent.click(boxes()[1]); });
    await waitFor(() => expect(barText()).toContain('已选 2 项'));
    await act(async () => { fireEvent.click(boxes()[0], { ctrlKey: true }); });
    await waitFor(() => expect(barText()).toContain('已选 1 项'));
  });

  it('select-all-filtered fetches across pages and keeps the batch confirmation gate', async () => {
    renderPage();
    await screen.findAllByText('任务-a');
    const acrossBtn = findBtn('全选当前筛选集');
    expect(acrossBtn).toBeTruthy();
    await act(async () => { fireEvent.click(acrossBtn!); });
    await waitFor(() => expect(api.listAll).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(barText()).toContain('已选 5 项'));
    fireEvent.click(findBtn('批量暂停')!);
    expect(api.batchPause).not.toHaveBeenCalled();
    await batchPopconfirm('taskList.batchPause.ask', 5, true);
    await waitFor(() => expect(api.batchPause).toHaveBeenCalledTimes(1));
    expect(api.batchPause.mock.calls[0][0]).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('header checkbox selects all visible page rows (all/none info types)', async () => {
    renderPage();
    await screen.findAllByText('任务-a');
    const header = document.body.querySelector('.ant-table-thead .ant-checkbox-input') as HTMLInputElement;
    expect(header).toBeTruthy();
    await act(async () => { fireEvent.click(header); });
    await waitFor(() => expect(barText()).toContain('已选 3 项'));
    await act(async () => { fireEvent.click(header); });
    await waitFor(() => expect(screen.queryByText('取消选择')).toBeNull());
  });

  it('controller hook applies pure-model shift range from the anchor', () => {
    const { result } = renderHook(() => useTaskListSelection({
      pageIds: ['a', 'b', 'c', 'd'],
      filteredIds: ['a', 'b', 'c', 'd'],
    }));
    act(() => result.current.selectAcross(['a']));
    act(() => {
      result.current.rowSelection.onSelect?.({ id: 'c' } as never, true, [], { shiftKey: true } as never);
      result.current.rowSelection.onChange?.(['c'], [], { type: 'single' });
    });
    expect(result.current.selectedIds).toEqual(['a', 'b', 'c']);
    expect(result.current.selection.anchorId).toBe('c');
  });

  it('controller hook reports mixed narrowing partial count', () => {
    const { result } = renderHook(() => useTaskListSelection({
      pageIds: ['a', 'b', 'c'],
      filteredIds: ['a', 'b', 'c'],
      applies: (id: string) => id !== 'b',
    }));
    act(() => result.current.selectAcross(['a', 'b', 'c']));
    expect(result.current.bulk.kind).toBe('mixed');
    expect(result.current.bulk.partialCount).toBe(1);
    expect(result.current.bulk.actionableIds).toEqual(['a', 'c']);
  });
});