/**
 * R107-U2: EmployeeListPage table row keyboard navigation (roving tabindex).
 * Covers: Arrow/Home/End focus movement, Space/Enter selection toggle with
 * aria-selected, focus-source marker, interactive-child key isolation,
 * source wiring and CSS focus-ring guard.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import EmployeeListPage from '../pages/EmployeeListPage';
import { useAuthStore } from '../store/auth';
import { employeesApi, type Employee } from '../api/employees';

vi.mock('../api/employees', () => ({
  employeesApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    archive: vi.fn(),
    listVersions: vi.fn(),
    createVersion: vi.fn(),
    updateVersion: vi.fn(),
    publishVersion: vi.fn(),
  },
}));
const mockedEmployees = vi.mocked(employeesApi, true);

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

const NOW = '2026-12-08T08:00:00.000Z';
const makeEmployee = (id: string, name: string): Employee => ({
  id,
  name,
  title: '报表自动化',
  status: 'published',
  currentVersion: { id: 'ver-1', version: 2, status: 'published' },
  updatedAt: NOW,
  createdAt: NOW,
} as unknown as Employee);

function renderPage() {
  return render(
    <MemoryRouter>
      <EmployeeListPage />
    </MemoryRouter>,
  );
}

const rows = () => Array.from(document.body.querySelectorAll<HTMLTableRowElement>('tr.ant-table-row'));

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
  mockedEmployees.list.mockResolvedValue({
    items: [
      makeEmployee('emp-1', '日报员工'),
      makeEmployee('emp-2', '巡检员工'),
      makeEmployee('emp-3', '汇总员工'),
    ],
    total: 3,
  } as never);
});

afterEach(() => {
  cleanup();
});

describe('R107-U2 EmployeeListPage row keyboard navigation', () => {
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
    fireEvent.keyDown(rows()[1], { key: 'Enter' });
    await waitFor(() => expect(rows()[1].getAttribute('aria-selected')).toBe('false'));
  });

  it('does not steal arrow keys from interactive descendants (name link)', async () => {
    renderPage();
    await waitFor(() => expect(rows().length).toBe(3));
    const link = rows()[0].querySelector('a');
    expect(link).toBeTruthy();
    act(() => { (link as HTMLAnchorElement).focus(); });
    fireEvent.keyDown(link as HTMLAnchorElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(link);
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

  it('source guard: EmployeeListPage wires onRow + hook + CSS, hook reuses pure helpers', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/pages/EmployeeListPage.tsx'), 'utf8');
    expect(src).toContain('onRow={rowKeyboardProps}');
    expect(src).toContain("from './employee-list/useEmployeeRowKeyboardNav'");
    expect(src).toContain("import '../styles/employee-list-row-keyboard.css'");
    expect(src).toContain('useEmployeeRowKeyboardNav({');
    const hook = readFileSync(
      resolve(process.cwd(), 'src/pages/employee-list/useEmployeeRowKeyboardNav.ts'),
      'utf8',
    );
    expect(hook).toContain("'aria-selected': selectedIds.includes(record.id)");
    expect(hook).toContain("from '../task-list/row-keyboard-nav'");
  });

  it('CSS guard: keyboard-only focus ring and pointer outline suppression', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/styles/employee-list-row-keyboard.css'),
      'utf8',
    );
    expect(css).toContain(".acf-employee-row-keyboard[data-row-focus='keyboard']:focus-visible");
    expect(css).toContain('outline: 2px solid');
    expect(css).toContain(".acf-employee-row-keyboard[data-row-focus='pointer']:focus-visible");
    expect(css).toContain('outline: none');
  });
});
