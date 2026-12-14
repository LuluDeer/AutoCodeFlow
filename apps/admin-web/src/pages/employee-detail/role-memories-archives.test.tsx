/**
 * Component tests for the employee-detail role-memory and session-archive tabs.
 *
 * Covers: role list + q search + pagination + empty state, archive list +
 * detail drawer + empty state, 403 without fake data, and page tab wiring.
 * UI copy in assertions comes from i18n so the file stays language-agnostic.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import EmployeeDetailPage from '../EmployeeDetailPage';
import EmployeeRoleMemoriesPanel from './EmployeeRoleMemoriesPanel';
import EmployeeSessionArchivesPanel from './EmployeeSessionArchivesPanel';
import { listRoleMemories, type MemoryResponseDto } from '../../api/memories';
import {
  getSessionArchive,
  listSessionArchives,
  type EmployeeSessionArchiveDto,
} from '../../api/session-archives';
import { employeesApi } from '../../api/employees';
import { capabilitiesApi } from '../../api/capabilities';
import { listAuditActions } from '../../api/audit-actions';
import { useAuthStore } from '../../store/auth';
import i18n from '../../i18n';

vi.mock('../../api/memories', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/memories')>();
  return { ...actual, listRoleMemories: vi.fn() };
});
vi.mock('../../api/session-archives', () => ({
  listSessionArchives: vi.fn(),
  getSessionArchive: vi.fn(),
}));
vi.mock('../../api/employees', () => ({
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
    listGrants: vi.fn(),
    createGrant: vi.fn(),
    revokeGrant: vi.fn(),
  },
  getEmployeeOrgTree: vi.fn(),
  getEmployeeReports: vi.fn(),
}));
vi.mock('../../api/capabilities', () => ({ capabilitiesApi: { list: vi.fn() } }));
vi.mock('../../api/audit-actions', () => ({
  listAuditActions: vi.fn(),
  AUDIT_ACTION_PAGE_SIZE: 50,
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const ROLE_ROWS: MemoryResponseDto[] = [
  {
    id: 'mem-1',
    employeeId: 'emp-1',
    content: 'budget rule for daily report',
    createdAt: '2026-12-01T08:00:00.000Z',
    scope: 'role',
    sensitivity: 'internal',
  },
  {
    id: 'mem-2',
    employeeId: 'emp-1',
    content: 'report export convention',
    createdAt: '2026-12-02T08:00:00.000Z',
    scope: 'role',
    sensitivity: 'public',
  },
];

const LONG_THREAD_ID = '11111111-2222-3333-4444-555555555555';
const ARCHIVE_ROW: EmployeeSessionArchiveDto = {
  id: 'arc-1',
  employeeId: 'emp-1',
  cloneId: null,
  userId: 1,
  sessionId: 'session-1',
  threadId: LONG_THREAD_ID,
  summary: 'Employee session archive: state completed; title Monthly Report.',
  archivedAt: '2026-12-11T10:00:00.000Z',
  createdAt: '2026-12-11T10:00:00.000Z',
};

function renderDetail(initialEntry = '/employees/emp-1') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/employees/:id" element={<EmployeeDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(listRoleMemories).mockReset().mockResolvedValue({
    data: ROLE_ROWS,
    total: ROLE_ROWS.length,
    page: 1,
    pageSize: 20,
  });
  vi.mocked(listSessionArchives).mockReset().mockResolvedValue({
    data: [ARCHIVE_ROW],
    total: 1,
    page: 1,
    pageSize: 20,
  });
  vi.mocked(getSessionArchive).mockReset().mockResolvedValue({
    ...ARCHIVE_ROW,
    summary: `${ARCHIVE_ROW.summary} Full text in drawer tail.`,
  });
  vi.mocked(employeesApi.get).mockReset().mockResolvedValue({
    id: 'emp-1',
    name: 'Daily Employee',
    title: 'Report automation',
    status: 'draft',
    currentVersion: null,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-08T08:00:00.000Z',
  } as never);
  vi.mocked(employeesApi.listVersions).mockReset().mockResolvedValue([]);
  vi.mocked(employeesApi.listGrants).mockReset().mockResolvedValue([]);
  vi.mocked(capabilitiesApi.list).mockReset().mockResolvedValue([]);
  vi.mocked(listAuditActions).mockReset().mockResolvedValue({
    data: [],
    total: 0,
    page: 1,
    pageSize: 50,
  });
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Role memories panel', () => {
  it('renders content, sensitivity and creation time', async () => {
    render(<EmployeeRoleMemoriesPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('role-memories-table')).toBeTruthy();
    expect(screen.getByText(ROLE_ROWS[0].content)).toBeTruthy();
    expect(screen.getByText(ROLE_ROWS[1].content)).toBeTruthy();
    expect(screen.getAllByTestId('role-memories-sensitivity')[0].textContent).toContain(
      i18n.t('empDetail.roleMemories.sensitivity.internal'),
    );
    expect(screen.getAllByTestId('role-memories-created-at')[0].textContent).not.toBe('');
    expect(listRoleMemories).toHaveBeenCalledWith('emp-1', { page: 1, pageSize: 20 });
  });

  it('q search resets to page 1 and is passed to the API', async () => {
    vi.mocked(listRoleMemories).mockResolvedValueOnce({
      data: [ROLE_ROWS[0]],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    render(<EmployeeRoleMemoriesPanel employeeId="emp-1" />);
    await screen.findByTestId('role-memories-table');

    fireEvent.change(screen.getByTestId('role-memories-search'), {
      target: { value: 'budget' },
    });
    fireEvent.click(screen.getByTestId('role-memories-search-button'));

    await waitFor(() =>
      expect(listRoleMemories).toHaveBeenLastCalledWith('emp-1', {
        q: 'budget',
        page: 1,
        pageSize: 20,
      }),
    );
    await screen.findByText(ROLE_ROWS[0].content);
  });

  it('pagination requests the selected page', async () => {
    vi.mocked(listRoleMemories).mockResolvedValue({
      data: ROLE_ROWS,
      total: 45,
      page: 1,
      pageSize: 20,
    });
    render(<EmployeeRoleMemoriesPanel employeeId="emp-1" />);
    await screen.findByTestId('role-memories-table');

    const next = document.querySelector('.ant-pagination-next');
    expect(next).not.toBeNull();
    fireEvent.click(next?.querySelector('button, a') ?? (next as Element));

    await waitFor(() =>
      expect(listRoleMemories).toHaveBeenCalledWith('emp-1', { page: 2, pageSize: 20 }),
    );
  });

  it('empty list renders only the empty state', async () => {
    vi.mocked(listRoleMemories).mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    render(<EmployeeRoleMemoriesPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('role-memories-empty')).toBeTruthy();
    expect(screen.queryByTestId('role-memories-content')).toBeNull();
  });

  it('403 renders no access instead of a table or fake rows', async () => {
    vi.mocked(listRoleMemories).mockRejectedValue({
      __status: 403,
      message: 'Forbidden',
    });
    render(<EmployeeRoleMemoriesPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('role-memories-forbidden')).toBeTruthy();
    expect(screen.queryByTestId('role-memories-table')).toBeNull();
    expect(screen.queryByTestId('role-memories-content')).toBeNull();
    expect(screen.queryByTestId('state-error')).toBeNull();
  });
});

describe('Session archives panel', () => {
  it('renders short thread id and deterministic summary', async () => {
    render(<EmployeeSessionArchivesPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('archives-table')).toBeTruthy();
    const shortThread = screen.getByTestId('archive-thread-id').textContent ?? '';
    expect(shortThread).toContain('…');
    expect(shortThread).not.toContain(LONG_THREAD_ID);
    expect(screen.getByTestId('archive-summary').textContent).toContain('session archive');
    expect(listSessionArchives).toHaveBeenCalledWith({
      employeeId: 'emp-1',
      page: 1,
      pageSize: 20,
    });
  });

  it('detail button opens the drawer with the full archive text', async () => {
    render(<EmployeeSessionArchivesPanel employeeId="emp-1" />);
    await screen.findByTestId('archives-table');

    fireEvent.click(screen.getByTestId('archive-open-detail'));

    expect(await screen.findByTestId('archive-detail-summary')).toBeTruthy();
    expect(screen.getByTestId('archive-detail-summary').textContent).toContain(
      'Full text in drawer tail.',
    );
    expect(getSessionArchive).toHaveBeenCalledWith('arc-1');
  });

  it('empty list renders only the empty state', async () => {
    vi.mocked(listSessionArchives).mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    render(<EmployeeSessionArchivesPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('archives-empty')).toBeTruthy();
    expect(screen.queryByTestId('archive-summary')).toBeNull();
  });

  it('403 renders no access instead of archive rows', async () => {
    vi.mocked(listSessionArchives).mockRejectedValue({
      __status: 403,
      message: 'Forbidden',
    });
    render(<EmployeeSessionArchivesPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('archives-forbidden')).toBeTruthy();
    expect(screen.queryByTestId('archives-table')).toBeNull();
    expect(screen.queryByTestId('archive-summary')).toBeNull();
  });
});

describe('Employee detail tab integration', () => {
  it('shows both new tabs, restores roleMemories deep link, keeps original tab keys', async () => {
    renderDetail('/employees/emp-1?tab=roleMemories');

    const roleTab = await screen.findByRole('tab', {
      name: i18n.t('empDetail.tab.roleMemories'),
    });
    expect(
      screen.getByRole('tab', { name: i18n.t('empDetail.tab.archives') }),
    ).toBeTruthy();
    await waitFor(() => expect(roleTab.getAttribute('aria-selected')).toBe('true'));
    expect(await screen.findByTestId('emp-tab-role-memories')).toBeTruthy();

    for (const label of [
      i18n.t('empDetail.tab.overview'),
      i18n.t('empDetail.tab.grants'),
      i18n.t('empDetail.tab.workItems'),
      i18n.t('empDetail.tab.org'),
      i18n.t('empDetail.tab.usage'),
      i18n.t('empDetail.tab.audit'),
    ]) {
      expect(screen.getByRole('tab', { name: label })).toBeTruthy();
    }
  });
});
