/**
 * R95-I3: bounded confirmDanger migration coverage.
 * Level 2 (jsdom): real antd Modal.confirm DOM on a wired destructive path +
 * source guards pinning all 11 migrated call sites to the single confirmDanger entry.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import EmployeeListPage from '../pages/EmployeeListPage';
import { employeesApi } from '../api/employees';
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
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const NOW = '2026-12-08T08:00:00.000Z';
const EMP = {
  id: 'emp-1', name: 'archive-target', title: 'report', status: 'published',
  currentVersion: { id: 'ver-1', version: 2, status: 'published' },
  updatedAt: NOW, createdAt: NOW,
} as never;

function clickConfirmLayerButton(indexFromEnd: number) {
  const layer = document.body.querySelector('.ant-modal-confirm') as HTMLElement | null;
  if (!layer) throw new Error('confirmDanger modal not mounted');
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  fireEvent.click(btns[btns.length - 1 - indexFromEnd]);
}

async function openArchiveConfirm() {
  render(<MemoryRouter initialEntries={['/employees']}><EmployeeListPage /></MemoryRouter>);
  const row = (await screen.findByText('archive-target')).closest('tr') as HTMLElement;
  const btn = Array.from(row.querySelectorAll('button')).find((b) =>
    (b.getAttribute('aria-label') ?? b.textContent ?? '').includes('归档'),
  );
  expect(btn, 'archive action button not found').toBeTruthy();
  fireEvent.click(btn!);
  await waitFor(() => expect(document.body.querySelector('.ant-modal-confirm')).toBeTruthy());
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
  vi.mocked(employeesApi.list).mockReset().mockResolvedValue({
    items: [EMP], list: [EMP], total: 1, page: 1, pageSize: 20,
  } as never);
  vi.mocked(employeesApi.archive).mockReset().mockResolvedValue({} as never);
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('R95-I3 confirmDanger migration', () => {
  it('wired EmployeeListPage archive: cancel does not archive', async () => {
    await openArchiveConfirm();
    clickConfirmLayerButton(1); // cancel
    expect(employeesApi.archive).not.toHaveBeenCalled();
  });

  it('wired EmployeeListPage archive: danger confirm archives the row', async () => {
    await openArchiveConfirm();
    clickConfirmLayerButton(0); // danger confirm
    await waitFor(() => expect(employeesApi.archive).toHaveBeenCalledWith('emp-1'));
  });

  it('source guard: all 11 migrated sites use confirmDanger, raw confirm removed', () => {
    const root = 'src/pages';
    const fullyMigrated = [
      'EmployeeListPage.tsx',
      'knowledge-base/KnowledgeBasePage.tsx',
      'compliance-checks/TemplatesTab.tsx',
      'oncall/RulesTab.tsx',
      'oncall/SchedulesTab.tsx',
      'EmployeeQuotaLayersPage.tsx',
      'agent-sessions/SessionControlPanel.tsx',
    ];
    for (const rel of fullyMigrated) {
      const src = readFileSync(`${root}/${rel}`, 'utf8');
      expect(src, rel).toContain('confirmDanger(');
      expect(src, rel).not.toMatch(/(Modal|confirmModal)\.confirm\(/);
    }
    const partial = [
      'ExecutorDetailPage.tsx',
      'AgentSessionsPage.tsx',
      'ExecutorPackagesPage.tsx',
    ];
    for (const rel of partial) {
      const src = readFileSync(`${root}/${rel}`, 'utf8');
      expect(src, rel).toContain('confirmDanger(');
    }
  });
});