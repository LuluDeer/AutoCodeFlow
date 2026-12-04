/**
 * R19/task-75：查询串持久化回归（jsdom 组件级，浏览器级见 e2e/ux-r19-browser-findings.spec.ts）。
 *
 * A. Sops 深链抽屉关闭后必须删除 `sop` / `assignment`，保留 `project` / `keep` 等其它键。
 * B. ApplicationDetail 切 Tab 不得整体替换查询串：`project`（全局项目上下文）与
 *    其它键必须保留。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import '../i18n';
import SopsPage from '../pages/SopsPage';
import ApplicationDetailPage from '../pages/ApplicationDetailPage';
import { sopsApi } from '../api/sops';
import { applicationsApi, deploymentsApi } from '../api/applications';
import { tasksApi } from '../api/tasks';
import { useAuthStore } from '../store/auth';

vi.mock('../api/sops', () => ({
  sopsApi: {
    list: vi.fn(), get: vi.fn(), draft: vi.fn(), updateDraft: vi.fn(), publish: vi.fn(),
    deprecate: vi.fn(), restore: vi.fn(), cancelAssignments: vi.fn(), assign: vi.fn(),
    versions: vi.fn(), assignments: vi.fn(), assignment: vi.fn(), replyClarification: vi.fn(),
    listAssignableExecutors: vi.fn(), assignmentMedia: vi.fn(), viewMedia: vi.fn(),
  },
}));
vi.mock('../api/applications', () => ({
  applicationsApi: {
    get: vi.fn(), update: vi.fn(), syncTasks: vi.fn(), getVersionHistory: vi.fn(),
    getReleases: vi.fn(), setCurrentVersion: vi.fn(), deployVersion: vi.fn(),
  },
  deploymentsApi: { list: vi.fn() },
}));
vi.mock('../api/tasks', () => ({ tasksApi: { list: vi.fn() } }));
vi.mock('../api/ai', () => ({ aiApi: { analyzeApp: vi.fn() } }));
vi.mock('../pages/AppDeploymentPage', () => ({
  default: () => <div data-testid="app-deployment-mock">deployments-mock</div>,
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const PROJECT_UUID = '7c2e1b90-bbbb-4bcd-8e2f-0123456789ab';
const ASSIGNMENT_UUID = '8d3f2ca1-cccc-4cde-9f30-123456789abc';

const sop = {
  id: 'sop-1', slug: 'demo', title: 'Demo SOP', status: 'published' as const, currentVersion: '1.0.0',
  applicationId: null, frontMatterJson: { goal: 'x' }, bodyMarkdown: 'body', createdBy: 'tester',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{location.search}</div>;
}

function searchOf(): string {
  return screen.getByTestId('location-probe').textContent ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(sopsApi.list).mockResolvedValue({ items: [sop], total: 1 });
  vi.mocked(sopsApi.get).mockResolvedValue(sop);
  vi.mocked(sopsApi.versions).mockResolvedValue([]);
  vi.mocked(sopsApi.assignments).mockResolvedValue([]);
  vi.mocked(applicationsApi.get).mockResolvedValue({
    id: 'app-1', name: 'demo-app', version: '1.2.0', runtime: 'python', status: 'active',
    createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-07T08:00:00Z',
  });
  vi.mocked(applicationsApi.getVersionHistory).mockResolvedValue([]);
  vi.mocked(applicationsApi.getReleases).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 200 } as never);
  vi.mocked(deploymentsApi.list).mockResolvedValue({ data: [], total: 0 } as never);
  vi.mocked(tasksApi.list).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
});

afterEach(cleanup);

describe('R19 · Sops 深链关闭清查询参数', () => {
  it('关闭抽屉删除 sop/assignment，保留 project/keep', async () => {
    render(
      <MemoryRouter initialEntries={[`/sops?sop=sop-1&assignment=${ASSIGNMENT_UUID}&project=${PROJECT_UUID}&keep=me`]}>
        <SopsPage />
        <LocationProbe />
      </MemoryRouter>,
    );
    await screen.findByText('demo 1.0.0');
    const close = document.querySelector('.ant-drawer-close') as HTMLButtonElement | null;
    expect(close).toBeTruthy();
    fireEvent.click(close!);
    await waitFor(() => expect(searchOf()).not.toContain('sop='));
    const params = new URLSearchParams(searchOf());
    expect(params.get('assignment')).toBeNull();
    expect(params.get('project')).toBe(PROJECT_UUID);
    expect(params.get('keep')).toBe('me');
  });
});

describe('R19 · ApplicationDetail 切 Tab 保留 project', () => {
  it('点击部署实例后 URL 仍带 project/keep，并写入 tab=deployments', async () => {
    render(
      <MemoryRouter initialEntries={[`/applications/app-1?project=${PROJECT_UUID}&keep=me`]}>
        <Routes>
          <Route path="/applications/:id" element={<><ApplicationDetailPage /><LocationProbe /></>} />
          <Route path="/applications" element={<div>app-list-mock</div>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findAllByText('demo-app');
    fireEvent.click(screen.getByText(/部署实例/));
    await waitFor(() => expect(new URLSearchParams(searchOf()).get('tab')).toBe('deployments'));
    const params = new URLSearchParams(searchOf());
    expect(params.get('project')).toBe(PROJECT_UUID);
    expect(params.get('keep')).toBe('me');
  });
});
