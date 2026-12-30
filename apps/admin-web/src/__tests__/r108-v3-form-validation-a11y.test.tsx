import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuthStore } from '../store/auth';
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { taskTemplatesApi } from '../api/task-templates';
import TaskFormPage from '../pages/TaskFormPage';
import {
  FORM_ERROR_ID_PREFIX,
  formItemErrorId,
  mergeDescribedBy,
  syncFormValidationA11y,
  focusFirstInvalidField,
} from '../utils/formValidationA11y';

vi.mock('../api/tasks', () => ({
  tasksApi: { get: vi.fn(), create: vi.fn(), update: vi.fn(), list: vi.fn(), listAll: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 }) },
}));
vi.mock('../api/executors', () => ({ executorsApi: { list: vi.fn(), getGroups: vi.fn(), getTags: vi.fn() } }));
vi.mock('../api/applications', () => ({ applicationsApi: { list: vi.fn() } }));
vi.mock('../api/task-templates', () => ({ taskTemplatesApi: { get: vi.fn(), list: vi.fn() } }));
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));

let mockRouteParams: { id?: string } = {};
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useBlocker: () => ({ state: 'unblocked' as const, proceed: () => {}, reset: () => {} }),
    useParams: () => mockRouteParams,
    useSearchParams: () => [new URLSearchParams('')],
    Link: (props: { to: string; children: React.ReactNode }) => <a href={props.to}>{props.children}</a>,
  };
});

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

const testQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  mockRouteParams = {};
  vi.mocked(executorsApi.list).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.getGroups).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.getTags).mockReset().mockResolvedValue([] as never);
  vi.mocked(applicationsApi.list).mockReset().mockResolvedValue([] as never);
  vi.mocked(taskTemplatesApi.get).mockReset().mockRejectedValue(new Error('no template') as never);
});
afterEach(() => cleanup());

describe('formValidationA11y pure helpers', () => {
  it('builds deterministic prefixed error ids', () => {
    const id = formItemErrorId('task-form', 'name');
    expect(id).toBe(`${FORM_ERROR_ID_PREFIX}-task-form-name`);
    expect(formItemErrorId('task-form', 'a/b')).toContain('a-b');
  });

  it('preserves unrelated describedby tokens and drops stale error ids', () => {
    expect(mergeDescribedBy('hint-1', 'err-1')).toBe('hint-1 err-1');
    expect(mergeDescribedBy('hint-1 acf-form-error-old', 'err-2')).toBe('hint-1 err-2');
    expect(mergeDescribedBy('hint-1 acf-form-error-old', null)).toBe('hint-1');
    expect(mergeDescribedBy('acf-form-error-old', null)).toBeUndefined();
    expect(mergeDescribedBy(null, 'err-1')).toBe('err-1');
  });

  it('syncs aria-invalid and aria-describedby on synthetic antd items and clears on recovery', () => {
    const container = document.createElement('div');
    container.innerHTML = '<div class="ant-form-item ant-form-item-has-error"><div class="ant-form-item-control-input"><input id="name" aria-describedby="hint" /></div><div class="ant-form-item-explain-error">required</div></div>';
    document.body.appendChild(container);
    expect(syncFormValidationA11y(container, 'task-form')).toBe(1);
    const input = container.querySelector('input')!;
    const err = container.querySelector('.ant-form-item-explain-error')!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(`hint ${err.id}`);
    expect(err.id.startsWith(FORM_ERROR_ID_PREFIX)).toBe(true);
    expect(focusFirstInvalidField(container, { reducedMotion: true })).toBe(true);
    expect(document.activeElement).toBe(input);
    container.querySelector('.ant-form-item')!.classList.remove('ant-form-item-has-error');
    err.remove();
    expect(syncFormValidationA11y(container, 'task-form')).toBe(0);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(input.getAttribute('aria-describedby')).toBe('hint');
    container.remove();
  });
});

describe('TaskFormPage form validation a11y contract', () => {
  it('links aria-invalid/aria-describedby to error text, focuses first error and clears on fix', async () => {
    render(
      <QueryClientProvider client={testQueryClient}>
        <TaskFormPage />
      </QueryClientProvider>,
    );
    await screen.findByPlaceholderText('daily-report');
    const nameInput = screen.getByPlaceholderText('daily-report');
    fireEvent.click(screen.getByRole('button', { name: /创建任务/ }));

    await waitFor(() => {
      expect(screen.getByTestId('task-form-validation-announcement').textContent).toContain('表单校验未通过');
      expect(nameInput.getAttribute('aria-invalid')).toBe('true');
    }, { timeout: 15000 });

    const describedBy = nameInput.getAttribute('aria-describedby') ?? '';
    const errorIds = describedBy.split(/\s+/).filter((id) => id.startsWith(FORM_ERROR_ID_PREFIX));
    expect(errorIds.length).toBeGreaterThan(0);
    for (const id of errorIds) {
      const described = document.getElementById(id);
      expect(described).toBeTruthy();
      expect(described?.classList.contains('ant-form-item-explain-error')).toBe(true);
    }
    expect(document.activeElement).toBe(nameInput);

    fireEvent.change(nameInput, { target: { value: 'valid-task-name' } });
    await waitFor(() => {
      expect(nameInput.hasAttribute('aria-invalid')).toBe(false);
    }, { timeout: 15000 });
    const afterDescribedBy = nameInput.getAttribute('aria-describedby') ?? '';
    expect(afterDescribedBy.split(/\s+/).some((id) => id.startsWith(FORM_ERROR_ID_PREFIX))).toBe(false);
  }, 20000);
});