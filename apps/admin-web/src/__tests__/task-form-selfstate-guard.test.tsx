/**
 * P1（本轮）：三个自持 state（executorMode/runtimeVersion/codeSource）
 * 改动必须置脏并同步进草稿——此前只走独立 setter，不触发 onValuesChange，
 * 导致「只改这三项」既没有未保存守卫，重进也没草稿。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import TaskFormPage from '../pages/TaskFormPage';
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { projectsApi } from '../api/projects';
import { DRAFT_SCHEMA_VERSION, draftKey, readDraft } from '../hooks/useDraft';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    get: vi.fn(), create: vi.fn(), update: vi.fn(), list: vi.fn(),
    listAll: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 }),
  },
}));
vi.mock('../api/executors', () => ({ executorsApi: { list: vi.fn(), getGroups: vi.fn(), getTags: vi.fn() } }));
vi.mock('../api/applications', () => ({ applicationsApi: { list: vi.fn() } }));
vi.mock('../api/projects', () => ({ projectsApi: { list: vi.fn() } }));
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const NEW_KEY = draftKey('taskform.draft', DRAFT_SCHEMA_VERSION, ['new']);

function renderForm() {
  const router = createMemoryRouter(
    [
      { path: '/tasks/new', element: <TaskFormPage /> },
      { path: '/tasks', element: <div>tasks-list-mock</div> },
    ],
    { initialEntries: ['/tasks/new'] },
  );
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function fireBeforeUnload(): boolean {
  const ev = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
}

function groupRadio(): HTMLInputElement {
  const el = document.querySelector('input[type="radio"][value="group"]') as HTMLInputElement | null;
  if (!el) throw new Error('未找到执行器策略 group 单选框');
  return el;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(executorsApi.list).mockResolvedValue([] as never);
  vi.mocked(executorsApi.getGroups).mockResolvedValue([] as never);
  vi.mocked(executorsApi.getTags).mockResolvedValue([] as never);
  vi.mocked(applicationsApi.list).mockResolvedValue([] as never);
  vi.mocked(projectsApi.list).mockResolvedValue([] as never);
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe('P1：自持 state 置脏 + 草稿同步', () => {
  it('只改 executorMode：beforeunload 被拦截，800ms 草稿带 executorMode=group', async () => {
    renderForm();
    await screen.findByPlaceholderText('daily-report');
    expect(fireBeforeUnload()).toBe(false);

    fireEvent.click(groupRadio());
    await waitFor(() => expect(fireBeforeUnload()).toBe(true));
    await waitFor(
      () => expect(readDraft<Record<string, unknown>>(NEW_KEY, DRAFT_SCHEMA_VERSION)?.data?.executorMode).toBe('group'),
      { timeout: 5000 },
    );
  });

  it('重进页面恢复自持 state 草稿：group 单选框被选中且守卫仍生效', async () => {
    const first = renderForm();
    await screen.findByPlaceholderText('daily-report');
    fireEvent.click(groupRadio());
    await waitFor(
      () => expect(readDraft(NEW_KEY, DRAFT_SCHEMA_VERSION)).not.toBeNull(),
      { timeout: 5000 },
    );
    first.unmount();

    renderForm();
    await waitFor(() => expect(groupRadio().checked).toBe(true));
    await waitFor(() => expect(fireBeforeUnload()).toBe(true));
  });
});
