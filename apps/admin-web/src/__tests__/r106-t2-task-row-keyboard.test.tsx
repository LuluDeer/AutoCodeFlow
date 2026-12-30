/**
 * R106-T2: TaskListPage table row keyboard navigation (roving tabindex).
 * Covers: Arrow/Home/End focus movement, Space/Enter selection toggle with
 * aria-selected, focus-source marker, interactive-child key isolation,
 * existing checkbox selection still working, and CSS focus-ring guard.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useAuthStore } from '../store/auth';
import { act, render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import TaskListPage from '../pages/TaskListPage';
import { nextRowFocusIndex, rowKeyboardDirection, shouldHandleRowKeyboardKey } from '../pages/task-list/row-keyboard-nav';
import { tasksApi, type Task } from '../api/tasks';

vi.mock('../api/tasks', async () => {
  const actual = await vi.importActual<typeof import('../api/tasks')>('../api/tasks');
  return {
    summarizeBatch: actual.summarizeBatch,
    tasksApi: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      trigger: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      batchTrigger: vi.fn(),
      batchPause: vi.fn(),
      batchResume: vi.fn(),
      batchDelete: vi.fn(),
    },
  };
});
const mockedTasks = vi.mocked(tasksApi, true);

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
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeTask = (over: Partial<Task> = {}): Task => ({
  id: 'task-1',
  name: 'Backup task',
  runtime: 'python',
  entrypoint: 'src/main.py',
  status: 'active',
  triggerType: 'cron',
  cronExpression: '0 2 * * *',
  maxRetry: 3,
  timeout: 300,
  priority: 2,
  createdAt: '2026-09-01T08:00:00Z',
  updatedAt: '2026-09-07T08:00:00Z',
  ...over,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks']}>
        <Routes>
          <Route path="/tasks" element={<TaskListPage />} />
          <Route path="/tasks/new" element={<div>task-form-mock</div>} />
          <Route path="/task-templates" element={<div>templates-mock</div>} />
          <Route path="/tasks/:id" element={<div>task-detail-mock</div>} />
          <Route path="/tasks/:id/edit" element={<div>task-edit-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const rows = () => Array.from(document.body.querySelectorAll<HTMLTableRowElement>('tr.ant-table-row'));

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  cleanup();
  vi.clearAllMocks();
  mockedTasks.list.mockResolvedValue({
    items: [
      makeTask({ id: 'task-1', name: 'Backup task' }),
      makeTask({ id: 'task-2', name: 'Patrol task', status: 'paused' }),
      makeTask({ id: 'task-3', name: 'Report task' }),
    ],
    total: 3,
    page: 1,
    pageSize: 20,
  });
});

afterEach(() => {
  cleanup();
});

describe('R106-T2 TaskListPage row keyboard navigation', () => {
  it('keeps a single roving tab stop and moves focus with Arrow/Home/End', async () => {
    renderPage();
    await waitFor(() => expect(rows().length).toBe(3));
    const [first, second, third] = rows();
    expect(first.tabIndex).toBe(0);
    expect(second.tabIndex).toBe(-1);
    expect(third.tabIndex).toBe(-1);

    act(() => { first.focus(); });
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    expect(rows()[1].tabIndex).toBe(0);
    expect(rows()[0].tabIndex).toBe(-1);
    expect(rows()[1].getAttribute('data-row-focus')).toBe('keyboard');

    fireEvent.keyDown(rows()[1], { key: 'End' });
    expect(document.activeElement).toBe(rows()[2]);
    fireEvent.keyDown(rows()[2], { key: 'Home' });
    expect(document.activeElement).toBe(rows()[0]);
    fireEvent.keyDown(rows()[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rows()[0]);
  });

  it('toggles selection with Space and Enter and reflects aria-selected', async () => {
    renderPage();
    await waitFor(() => expect(rows().length).toBe(3));
    const second = rows()[1];
    expect(second.getAttribute('aria-selected')).toBe('false');
    act(() => { second.focus(); });
    fireEvent.keyDown(second, { key: ' ' });
    await waitFor(() => expect(rows()[1].getAttribute('aria-selected')).toBe('true'));
    expect((document.body.querySelectorAll('.ant-table-row .ant-checkbox-input')[1] as HTMLInputElement).checked).toBe(true);
    fireEvent.keyDown(rows()[1], { key: 'Enter' });
    await waitFor(() => expect(rows()[1].getAttribute('aria-selected')).toBe('false'));
    expect((document.body.querySelectorAll('.ant-table-row .ant-checkbox-input')[1] as HTMLInputElement).checked).toBe(false);
  });

  it('does not steal arrow keys from interactive descendants (row checkbox)', async () => {
    renderPage();
    await waitFor(() => expect(rows().length).toBe(3));
    const checkbox = document.body.querySelectorAll('.ant-table-row .ant-checkbox-input')[0] as HTMLInputElement;
    act(() => { checkbox.focus(); });
    fireEvent.keyDown(checkbox, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(checkbox);
    expect(rows()[1].tabIndex).toBe(-1);
  });

  it('marks pointer focus separately from keyboard focus', async () => {
    renderPage();
    await waitFor(() => expect(rows().length).toBe(3));
    const second = rows()[1];
    fireEvent.mouseDown(second);
    fireEvent.focus(second);
    await waitFor(() => expect(rows()[1].getAttribute('data-row-focus')).toBe('pointer'));
    fireEvent.keyDown(rows()[1], { key: 'ArrowDown' });
    await waitFor(() => expect(rows()[2].getAttribute('data-row-focus')).toBe('keyboard'));
  });

  it('keeps existing checkbox selection and batch toolbar working', async () => {
    renderPage();
    await waitFor(() => expect(rows().length).toBe(3));
    const checkbox = document.body.querySelectorAll('.ant-table-row .ant-checkbox-input')[0] as HTMLInputElement;
    fireEvent.click(checkbox);
    await waitFor(() => expect(rows()[0].getAttribute('aria-selected')).toBe('true'));
    expect(document.body.querySelector('.ant-table-row-selected')).toBeTruthy();
  });

  it('source guard: TaskListPage wires onRow + hook + CSS, hook owns aria-selected', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/pages/TaskListPage.tsx'), 'utf8');
    expect(src).toContain('onRow={rowKeyboardProps}');
    expect(src).toContain("from './task-list/useTaskRowKeyboardNav'");
    expect(src).toContain("import '../styles/task-list-row-keyboard.css'");
    expect(src).toContain('useTaskRowKeyboardNav({');
    const hook = readFileSync(resolve(process.cwd(), 'src/pages/task-list/useTaskRowKeyboardNav.ts'), 'utf8');
    expect(hook).toContain("'aria-selected': selectedIds.includes(record.id)");
    expect(hook).toContain("from './row-keyboard-nav'");
  });

  it('CSS guard: keyboard-only focus ring and pointer outline suppression', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/task-list-row-keyboard.css'), 'utf8');
    expect(css).toContain(".acf-task-row-keyboard[data-row-focus='keyboard']:focus-visible");
    expect(css).toContain('outline: 2px solid');
    expect(css).toContain(".acf-task-row-keyboard[data-row-focus='pointer']:focus-visible");
    expect(css).toContain('outline: none');
  });
});
describe('row-keyboard-nav', () => {
  it('maps arrow/home/end keys to directions and ignores others', () => {
    expect(rowKeyboardDirection('ArrowDown')).toBe('next');
    expect(rowKeyboardDirection('ArrowUp')).toBe('prev');
    expect(rowKeyboardDirection('Home')).toBe('first');
    expect(rowKeyboardDirection('End')).toBe('last');
    expect(rowKeyboardDirection(' ')).toBeNull();
    expect(rowKeyboardDirection('Enter')).toBeNull();
    expect(rowKeyboardDirection('a')).toBeNull();
  });

  it('clamps next/prev at both ends and handles empty lists', () => {
    expect(nextRowFocusIndex(0, 3, 'next')).toBe(1);
    expect(nextRowFocusIndex(2, 3, 'next')).toBe(2);
    expect(nextRowFocusIndex(0, 3, 'prev')).toBe(0);
    expect(nextRowFocusIndex(1, 3, 'prev')).toBe(0);
    expect(nextRowFocusIndex(1, 3, 'first')).toBe(0);
    expect(nextRowFocusIndex(0, 3, 'last')).toBe(2);
    expect(nextRowFocusIndex(0, 0, 'next')).toBeNull();
  });

  it('recovers from out-of-range or non-finite current index', () => {
    expect(nextRowFocusIndex(9, 3, 'next')).toBe(1);
    expect(nextRowFocusIndex(-5, 3, 'next')).toBe(1);
    expect(nextRowFocusIndex(Number.NaN, 3, 'last')).toBe(2);
  });

  it('handles keys on the row itself but not on interactive descendants', () => {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    const button = document.createElement('button');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    const label = document.createElement('label');
    const span = document.createElement('span');
    cell.appendChild(button);
    cell.appendChild(checkbox);
    cell.appendChild(label);
    cell.appendChild(span);
    row.appendChild(cell);
    expect(shouldHandleRowKeyboardKey(row, row)).toBe(true);
    expect(shouldHandleRowKeyboardKey(null, row)).toBe(true);
    expect(shouldHandleRowKeyboardKey(span, row)).toBe(true);
    expect(shouldHandleRowKeyboardKey(button, row)).toBe(false);
    expect(shouldHandleRowKeyboardKey(checkbox, row)).toBe(false);
    expect(shouldHandleRowKeyboardKey(label, row)).toBe(false);
  });
});
