/**
 * R80-U4（W-5）：员工详情页必须提供「员工的一天」入口。
 *
 * 背景（R79-A 只读审计）：`/employee-desk/:employeeId/day` 只有路由与深链，
 * 全仓除 router.tsx:265 外 0 处 `employee-desk/` 引用 ⇒ 真实用户无法从任何页面进入。
 * 本用例钉死三件事：① 详情页头部渲染出指向 `/employee-desk/<id>/day` 的**真链接**（断言 href）；
 * ② 该链接可被键盘聚焦（原生 <a>）；③ 点击后确实落在员工的一天路由上。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import EmployeeDetailPage from '../pages/EmployeeDetailPage';
import { employeesApi } from '../api/employees';
import { capabilitiesApi } from '../api/capabilities';
import { listAuditActions } from '../api/audit-actions';
import { useAuthStore } from '../store/auth';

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
    listGrants: vi.fn(),
    createGrant: vi.fn(),
    revokeGrant: vi.fn(),
    listAppointments: vi.fn(),
    reactivate: vi.fn(),
  },
  getEmployeeOrgTree: vi.fn(),
  getEmployeeReports: vi.fn(),
}));
vi.mock('../api/capabilities', () => ({ capabilitiesApi: { list: vi.fn() } }));
vi.mock('../api/audit-actions', () => ({ listAuditActions: vi.fn(), AUDIT_ACTION_PAGE_SIZE: 50 }));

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
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const EMPLOYEE = {
  id: 'emp-1',
  name: '日报员工',
  title: '报表自动化',
  status: 'published',
  currentVersion: { id: 'ver-2', version: 2, status: 'published' },
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-08T08:00:00.000Z',
} as never;

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>;
}

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/employees/emp-1']}>
      <LocationProbe />
      <Routes>
        <Route path="/employees/:id" element={<EmployeeDetailPage />} />
        <Route path="/employee-desk/:employeeId/day" element={<div data-testid="day-stub" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(employeesApi.get).mockReset().mockResolvedValue(EMPLOYEE);
  vi.mocked(employeesApi.listVersions).mockReset().mockResolvedValue([]);
  vi.mocked(employeesApi.listGrants).mockReset().mockResolvedValue([]);
  vi.mocked(employeesApi.listAppointments).mockReset().mockResolvedValue({ data: [], total: 0, limit: 50 });
  vi.mocked(capabilitiesApi.list).mockReset().mockResolvedValue([]);
  vi.mocked(listAuditActions).mockReset().mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 50 });
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('W-5 员工的一天入口', () => {
  it('详情页头部渲染指向 /employee-desk/<id>/day 的真链接，点击落到员工的一天路由', async () => {
    renderDetail();
    const entry = await screen.findByTestId('employee-day-entry');
    expect(entry.tagName).toBe('A');
    expect(entry.getAttribute('href')).toBe('/employee-desk/emp-1/day');
    // 可键盘聚焦：原生锚点带 tabindex 0 语义（未显式置 -1）。
    expect(entry.getAttribute('tabindex')).toBeNull();
    fireEvent.click(entry);
    expect(await screen.findByTestId('day-stub')).toBeTruthy();
    expect(screen.getByTestId('location-probe').textContent).toBe('/employee-desk/emp-1/day');
  });
});