/**
 * R109-W3：TaskFormPage 三态未保存离开守卫（真 antd DOM + 真 data router）。
 * 覆盖：三态弹窗、保存并离开成功、保存失败 fail-closed、并发编辑 assertUnchanged
 * fail-closed、放弃并离开、GLUE-DIRTY-01（glue 脏态拦截 + 并发编辑失效）。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TaskFormPage from '../pages/TaskFormPage';
import { tasksApi } from '../api/tasks';
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { projectsApi } from '../api/projects';
import { setLanguage } from '../i18n';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    get: vi.fn(), create: vi.fn(), update: vi.fn(), updateGlue: vi.fn(),
    list: vi.fn(), listAll: vi.fn(),
  },
}));
vi.mock('../api/executors', () => ({ executorsApi: { list: vi.fn(), getGroups: vi.fn(), getTags: vi.fn() } }));
vi.mock('../api/applications', () => ({ applicationsApi: { list: vi.fn() } }));
vi.mock('../api/projects', () => ({ projectsApi: { list: vi.fn() } }));
vi.mock('../components/GlueEditor', () => ({
  default: ({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) => (
    <div data-testid="glue-editor">
      <button type="button" data-testid="glue-toggle" onClick={() => onDirtyChange?.(true)}>
        glue-dirty
      </button>
    </div>
  ),
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const EDIT_TASK = {
  id: 'task-1',
  name: 'my-task',
  runtime: 'python',
  entrypoint: 'tasks/main.py',
  triggerType: 'manual',
  status: 'active',
  maxRetry: 3,
  retryDelay: 0,
  timeout: 300,
  priority: 2,
  updatedAt: '2026-01-01T00:00:00Z',
};

function renderForm() {
  const router = createMemoryRouter(
    [
      { path: '/tasks', element: <div data-testid="tasks-list-stub">tasks</div> },
      { path: '/tasks/:id/edit', element: <TaskFormPage /> },
      { path: '/tasks/:id', element: <div data-testid="task-detail-stub">detail</div> },
    ],
    { initialEntries: ['/tasks', '/tasks/task-1/edit'], initialIndex: 1 },
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ConfigProvider theme={{ token: { motion: false } }}>
        <RouterProvider router={router} />
      </ConfigProvider>
    </QueryClientProvider>,
  );
  return router;
}

async function dirtyForm() {
  const nameInput = (await screen.findByPlaceholderText('daily-report')) as HTMLInputElement;
  await waitFor(() => expect(nameInput.value).toBe('my-task'));
  fireEvent.change(nameInput, { target: { value: 'my-task-renamed' } });
  return nameInput;
}

async function openDialog() {
  const link = screen.getByRole('link', { name: 'Task Scheduling' });
  await act(async () => { fireEvent.click(link); });
  return screen.findByRole('dialog');
}

beforeEach(async () => {
  await setLanguage('en');
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(tasksApi.get).mockReset().mockResolvedValue(EDIT_TASK as never);
  vi.mocked(tasksApi.update).mockReset().mockResolvedValue({ ...EDIT_TASK, name: 'my-task-renamed' } as never);
  vi.mocked(tasksApi.create).mockReset().mockResolvedValue({ id: 'brand-new' } as never);
  vi.mocked(tasksApi.listAll).mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 } as never);
  vi.mocked(executorsApi.list).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.getGroups).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.getTags).mockReset().mockResolvedValue([] as never);
  vi.mocked(applicationsApi.list).mockReset().mockResolvedValue([] as never);
  vi.mocked(projectsApi.list).mockReset().mockResolvedValue([] as never);
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe('R109-W3: TaskFormPage three-state unsaved dialog', () => {
  it('shows three explicit actions when dirty and stays on Stay', async () => {
    const router = renderForm();
    await dirtyForm();
    const dialog = await openDialog();
    expect(within(dialog).getByRole('button', { name: /Save & Leave/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /^Leave$/ })).toBeTruthy();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Stay$/ })); });
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
    expect(router.state.location.pathname).toBe('/tasks/task-1/edit');
    expect(tasksApi.update).not.toHaveBeenCalled();
  }, 20_000);

  it('saves then leaves on Save & Leave, with no duplicate navigation', async () => {
    const router = renderForm();
    await dirtyForm();
    const dialog = await openDialog();
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    await waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks/task-1'));
    expect(screen.getByTestId('task-detail-stub')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 20_000);

  it('fails closed when save fails (no proceed, no dirty cleared)', async () => {
    vi.mocked(tasksApi.update).mockRejectedValueOnce(new Error('server down'));
    const router = renderForm();
    await dirtyForm();
    const dialog = await openDialog();
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    await waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));
    expect(router.state.location.pathname).toBe('/tasks/task-1/edit');
    expect(screen.getByRole('dialog')).toBeTruthy();
  }, 20_000);

  it('fails closed on concurrent draft edit and refreshes snapshot for re-confirmation', async () => {
    const router = renderForm();
    const nameInput = await dirtyForm();
    const dialog = await openDialog();
    // 确认框打开期间并发编辑：修订号变化。
    fireEvent.change(nameInput, { target: { value: 'my-task-concurrent' } });
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    expect(screen.getByTestId('unsaved-stale-warning').getAttribute('role')).toBe('alert');
    expect(tasksApi.update).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe('/tasks/task-1/edit');
    // 快照已刷新：再次确认应成功保存并离开。
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    await waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks/task-1'));
  }, 20_000);

  it('discards and leaves without saving', async () => {
    const router = renderForm();
    await dirtyForm();
    const dialog = await openDialog();
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-discard-leave')); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
    expect(tasksApi.update).not.toHaveBeenCalled();
  }, 20_000);

  it('keeps GLUE-DIRTY-01 interception and fails closed on concurrent glue edit', async () => {
    const router = renderForm();
    await screen.findByPlaceholderText('daily-report');
    await screen.findByTestId('glue-toggle');
    // 表单未脏，仅 Glue 脚本脏：仍须拦截。
    await act(async () => { fireEvent.click(screen.getByTestId('glue-toggle')); });
    const dialog = await openDialog();
    // 确认期间并发 Glue 编辑 → 修订号变化 → stale，不保存不离开。
    fireEvent.click(screen.getByTestId('glue-toggle'));
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    expect(screen.getByTestId('unsaved-stale-warning').getAttribute('role')).toBe('alert');
    expect(tasksApi.update).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe('/tasks/task-1/edit');
  }, 20_000);
});
