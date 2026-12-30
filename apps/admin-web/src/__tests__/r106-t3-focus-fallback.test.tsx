/**
 * R106-T3: focus falls back to nearest surviving row (or table container) after archive.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import EmployeeListPage from '../pages/EmployeeListPage';
import { employeesApi, type Employee } from '../api/employees';
import { useAuthStore } from '../store/auth';

vi.mock('../api/employees', () => ({
  employeesApi: {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), archive: vi.fn(),
    listVersions: vi.fn(), createVersion: vi.fn(), updateVersion: vi.fn(), publishVersion: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {},
    removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const NOW = '2026-12-08T08:00:00.000Z';
function makeEmployee(id: string, name: string): Employee {
  return { id, name, title: '报表自动化', status: 'published',
    currentVersion: { id: `ver-${id}`, version: 2, status: 'published' },
    updatedAt: NOW, createdAt: NOW } as never;
}

let currentRows: Employee[] = [];

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
  currentRows = [makeEmployee('emp-1', 'alpha'), makeEmployee('emp-2', 'beta'), makeEmployee('emp-3', 'gamma')];
  vi.mocked(employeesApi.list).mockReset().mockImplementation(async () => ({
    items: currentRows, list: currentRows, total: currentRows.length, page: 1, pageSize: 10,
  } as never));
  vi.mocked(employeesApi.archive).mockReset().mockImplementation(async (id: string) => {
    currentRows = currentRows.filter((r) => r.id !== id);
    return {} as never;
  });
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

async function triggerArchive(employeeId: string): Promise<void> {
  render(<MemoryRouter initialEntries={['/employees']}><EmployeeListPage /></MemoryRouter>);
  const row = (await screen.findByText(employeeId === 'emp-1' ? 'alpha' : employeeId === 'emp-2' ? 'beta' : 'gamma'))
    .closest('tr') as HTMLElement;
  const btn = Array.from(row.querySelectorAll('button')).find((b) =>
    (b.getAttribute('aria-label') ?? b.textContent ?? '').includes('归档'),
  );
  expect(btn, 'archive action button not found').toBeTruthy();
  fireEvent.click(btn!);
  await waitFor(() => expect(document.body.querySelector('.ant-modal-confirm')).toBeTruthy());
  const layer = document.body.querySelector('.ant-modal-confirm') as HTMLElement;
  const buttons = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  fireEvent.click(buttons[buttons.length - 1]); // danger confirm (ok button)
  await waitFor(() => expect(employeesApi.archive).toHaveBeenCalledWith(employeeId));
}

describe('R106-T3 focus fallback on row removal', () => {
  it('deleting the middle row focuses the next surviving row', async () => {
    await triggerArchive('emp-2');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-row-key')).toBe('emp-3'));
  });

  it('deleting the last row focuses the previous surviving row', async () => {
    await triggerArchive('emp-3');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-row-key')).toBe('emp-2'));
  });

  it('deleting the only row focuses the table container, never body', async () => {
    currentRows = [makeEmployee('emp-1', 'alpha')];
    await triggerArchive('emp-1');
    await waitFor(() => expect(document.activeElement?.classList.contains('cx-card-body--table')).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
  });
});