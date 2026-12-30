/**
 * R105-S1: EmployeeListPage scroll position memory / anchor restore (level 2 jsdom).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmployeeListPage from '../pages/EmployeeListPage';
import { employeesApi, type Employee } from '../api/employees';
import { useAuthStore } from '../store/auth';

vi.mock('../api/employees', () => ({
  employeesApi: {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), archive: vi.fn(),
    listVersions: vi.fn(), createVersion: vi.fn(), updateVersion: vi.fn(), publishVersion: vi.fn(),
  },
}));

const STORAGE_KEY = 'acf.list-scroll-anchor.v1:employee-list';
const ROW_HEIGHT = 64;
let topShift = 0;
const scrollTo = vi.fn((_x: number, y: number) => {
  Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: y });
});

function makeEmployee(index: number): Employee {
  const now = '2026-12-08T08:00:00.000Z';
  return {
    id: `emp-${index}`,
    name: `Employee ${index}`,
    title: 'Tester',
    status: 'published',
    currentVersion: { id: `ver-${index}`, version: 1, status: 'published' },
    updatedAt: now, createdAt: now,
  } as unknown as Employee;
}

const ROWS = Array.from({ length: 6 }, (_, i) => makeEmployee(i + 1));

const originalRect = HTMLElement.prototype.getBoundingClientRect;
const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  topShift = 0;
  scrollTo.mockClear();
  sessionStorage.clear();
  Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 0 });
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  HTMLElement.prototype.getBoundingClientRect = function () {
    const id = this.getAttribute?.('data-row-key');
    const idx = id ? Number(id.replace('emp-', '')) - 1 : -1;
    if (Number.isInteger(idx) && idx >= 0) {
      const top = idx * ROW_HEIGHT + topShift;
      return { x: 0, y: top, top, left: 0, right: 0, bottom: top + ROW_HEIGHT,
        width: 800, height: ROW_HEIGHT, toJSON: () => ({}) } as DOMRect;
    }
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0,
      width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
  };
  vi.mocked(employeesApi.list).mockReset().mockResolvedValue({ items: ROWS, total: ROWS.length });
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
});

afterEach(() => {
  cleanup();
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

function renderPage() {
  return render(<MemoryRouter><EmployeeListPage /></MemoryRouter>);
}

describe('EmployeeListPage scroll anchor', () => {
  it('restores by anchor row after leaving and returning to the same query', async () => {
    const first = renderPage();
    await waitFor(() => expect(screen.getByText('Employee 3')).toBeTruthy());
      Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 180 });
    fireEvent.scroll(window);
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    expect(stored?.anchorId).toBe('emp-3');
    expect(stored?.anchorOffsetPx).toBe(52);
    first.unmount();

    // Return with shifted row tops (+32px): anchor-relative restore follows row 3.
    topShift = 32;
      scrollTo.mockClear();
    Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 0 });
    renderPage();
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 212));
  });

  it('invalidates the stored anchor when the filter changes (no stale restore)', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Employee 3')).toBeTruthy());
      Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 180 });
    fireEvent.scroll(window);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('搜索名称、岗位'), { target: { value: 'Employee 5' } });
    await waitFor(() => expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull());
      scrollTo.mockClear();
    Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 0 });
    cleanup();
    renderPage();
    await waitFor(() => expect(screen.getByText('Employee 3')).toBeTruthy());
    expect(scrollTo).not.toHaveBeenCalled();
  });
});