/**
 * P1.5 工作台驾驶舱（单测 / 内存替身）：
 * URL section、四面板渲染、独立错误、筛选/空态。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { setLanguage } from '../../i18n';
import WorkbenchPage from '../WorkbenchPage';
import { useAuthStore } from '../../store/auth';
import { client } from '../../api/client';
import { employeesApi } from '../../api/employees';
import { listEmployeeDecisions } from '../../api/employee-decisions';
import { listEmployeeWorkItems } from '../../api/employee-work-items';
import { getEmployeeOrgTree } from '../../api/employees';

vi.mock('../../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}));
vi.mock('../../api/employees', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/employees')>();
  return {
    ...actual,
    employeesApi: { ...actual.employeesApi, list: vi.fn() },
    getEmployeeOrgTree: vi.fn(),
  };
});
vi.mock('../../api/employee-decisions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/employee-decisions')>();
  return { ...actual, listEmployeeDecisions: vi.fn() };
});
vi.mock('../../api/employee-work-items', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/employee-work-items')>();
  return { ...actual, listEmployeeWorkItems: vi.fn() };
});

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}

const mockClient = vi.mocked(client);
const mockEmployeeList = vi.mocked(employeesApi.list);
const mockDecisions = vi.mocked(listEmployeeDecisions);
const mockWorkItems = vi.mocked(listEmployeeWorkItems);
const mockOrgTree = vi.mocked(getEmployeeOrgTree);

function loc() {
  return { pathname: '/', search: '' };
}

function LocationProbe({ onLocation }: { onLocation: (value: ReturnType<typeof loc>) => void }) {
  const location = useLocation();
  onLocation({ pathname: location.pathname, search: location.search });
  return null;
}

function renderCockpit(path: string, onLocation?: (value: ReturnType<typeof loc>) => void) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <WorkbenchPage />
      {onLocation ? <LocationProbe onLocation={onLocation} /> : null}
    </MemoryRouter>,
  );
}

function employee(id: string, name: string, title = '报表自动化') {
  return { id, name, title, status: 'published' } as Awaited<ReturnType<typeof employeesApi.list>>['items'][number];
}

const cloneRows = [
  {
    id: 'clone-1',
    employeeId: 'emp-1',
    ownerUserId: 11,
    ownerUsername: 'alice',
    ownerEmail: 'alice@example.com',
    status: 'active',
    lastActiveAt: '2026-12-13T08:00:00.000Z',
    createdAt: '2026-12-01T08:00:00.000Z',
  },
  {
    id: 'clone-2',
    employeeId: 'emp-1',
    ownerUserId: 12,
    ownerUsername: 'bob',
    ownerEmail: null,
    status: 'paused',
    lastActiveAt: null,
    createdAt: '2026-12-02T08:00:00.000Z',
  },
];

const decisionRows = [
  {
    id: 'decision-1',
    employeeId: 'emp-1',
    cloneId: 'clone-1',
    kind: 'fact',
    status: 'proposed',
    question: '是否覆盖客户预算？',
    slaAt: '2026-12-14T21:00:00.000Z',
    createdAt: '2026-12-14T18:00:00.000Z',
  },
  {
    id: 'decision-2',
    employeeId: 'emp-1',
    cloneId: 'clone-1',
    kind: 'strategy',
    status: 'proposed',
    question: '是否采用新口径？',
    slaAt: '2026-12-14T19:00:00.000Z',
    createdAt: '2026-12-14T17:00:00.000Z',
  },
] as unknown as Awaited<ReturnType<typeof listEmployeeDecisions>>['items'];

const workRows = [
  {
    id: 'work-1',
    employeeId: 'emp-1',
    cloneId: 'clone-1',
    businessObjectId: 'biz-1',
    businessObjectName: '季度招聘方案',
    employeeName: '小语',
    cloneOwnerName: 'alice',
    state: 'running',
    priority: 5,
    source: 'human',
    acceptanceCriteria: { note: '完成初稿' },
    slaAt: null,
    slaExpired: false,
    createdAt: '2026-12-13T08:00:00.000Z',
    updatedAt: '2026-12-14T08:00:00.000Z',
  },
] as unknown as Awaited<ReturnType<typeof listEmployeeWorkItems>>['data'];

beforeEach(async () => {
  await setLanguage('zh');
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
  mockEmployeeList.mockReset().mockResolvedValue({
    items: [employee('emp-1', '小语'), employee('emp-2', '周报员工')],
    total: 2,
  });
  mockClient.get.mockReset().mockResolvedValue(cloneRows);
  mockClient.post.mockReset().mockResolvedValue(cloneRows[0]);
  mockDecisions.mockReset().mockResolvedValue({ items: decisionRows, total: 2 });
  mockWorkItems.mockReset().mockResolvedValue({ data: workRows, total: 1, page: 1, pageSize: 20 });
  mockOrgTree.mockReset().mockResolvedValue({
    nodes: [
      { id: 'emp-1', name: '小语', title: '报表自动化', grade: 'L2', status: 'published', managerId: null, directReportCount: 1 },
      { id: 'emp-2', name: '周报员工', title: '周报', grade: 'L1', status: 'draft', managerId: 'emp-1', directReportCount: 0 },
    ],
    roots: ['emp-1'],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('P1.5 工作台驾驶舱', () => {
  it('默认 section=clones；非法 section 回退；深链 decisions 打开对应面板', async () => {
    renderCockpit('/workbench?view=cockpit');
    expect(await screen.findByTestId('cockpit-clones')).toBeTruthy();

    cleanup();
    renderCockpit('/workbench?view=cockpit&section=bogus');
    expect(await screen.findByTestId('cockpit-clones')).toBeTruthy();

    cleanup();
    renderCockpit('/workbench?view=cockpit&section=decisions');
    expect(await screen.findByTestId('cockpit-decisions')).toBeTruthy();
  });

  it('四个面板各自渲染真实数据，SLA 超时置顶', async () => {
    renderCockpit('/workbench?view=cockpit&section=clones&employeeId=emp-1');
    expect(await screen.findByText('alice')).toBeTruthy();
    expect(screen.getByText('bob')).toBeTruthy();
    cleanup();

    renderCockpit('/workbench?view=cockpit&section=decisions');
    await screen.findAllByTestId('cockpit-decision-question');
    expect(screen.getAllByTestId('cockpit-decision-question')[0].textContent).toBe('是否采用新口径？');
    cleanup();

    renderCockpit('/workbench?view=cockpit&section=work-items');
    expect(await screen.findByTestId('cockpit-work-object')).toBeTruthy();
    expect(screen.getByText('季度招聘方案')).toBeTruthy();
    cleanup();

    renderCockpit('/workbench?view=cockpit&section=org');
    expect(await screen.findByTestId('cockpit-org-tree')).toBeTruthy();
    expect(screen.getAllByTestId('cockpit-org-node').length).toBeGreaterThanOrEqual(2);
  });

  it('单面板错误独立：clones 失败不影响 org 面板渲染', async () => {
    mockClient.get.mockRejectedValueOnce(new Error('clones 500'));
    renderCockpit('/workbench?view=cockpit&section=clones&employeeId=emp-1');
    expect(await screen.findByText('该面板加载失败，请重试。')).toBeTruthy();

    mockEmployeeList.mockResolvedValue({ items: [], total: 0 });
    renderCockpit('/workbench?view=cockpit&section=org');
    expect(await screen.findByTestId('cockpit-org-tree')).toBeTruthy();
  });

  it('筛选写入 URL：状态筛选与分页可从搜索参数恢复', async () => {
    let captured = '';
    renderCockpit('/workbench?view=cockpit&section=decisions&decisionStatus=decided', (value) => {
      captured = value.search;
    });
    await screen.findByTestId('cockpit-decisions');
    await waitFor(() => expect(mockDecisions).toHaveBeenCalledWith(expect.objectContaining({ status: 'decided' })));
    expect(captured).toContain('section=decisions');
    expect(captured).toContain('decisionStatus=decided');

    cleanup();
    mockDecisions.mockClear();
    renderCockpit('/workbench?view=cockpit&section=decisions&decisionPage=2');
    await screen.findByTestId('cockpit-decisions');
    await waitFor(() => expect(mockDecisions).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
  });

  it('空态提供出口：决策空列表显示清除筛选与查看已裁决', async () => {
    mockDecisions.mockResolvedValue({ items: [], total: 0 });
    renderCockpit('/workbench?view=cockpit&section=decisions');
    expect(await screen.findByTestId('cockpit-decision-clear')).toBeTruthy();
    expect(screen.getByTestId('cockpit-decision-decided')).toBeTruthy();
  });

  it('分身台账提供 ADMIN 暂停/恢复操作并调用既有端点', async () => {
    renderCockpit('/workbench?view=cockpit&section=clones&employeeId=emp-1');
    await screen.findByText('alice');
    fireEvent.click(await screen.findByTestId('cockpit-clone-pause'));
    await waitFor(() => expect(mockClient.post).toHaveBeenCalledWith('/employee-clones/clone-1/pause'));

    cleanup();
    mockClient.post.mockClear();
    renderCockpit('/workbench?view=cockpit&section=clones&employeeId=emp-1');
    await screen.findByText('bob');
    fireEvent.click(await screen.findByTestId('cockpit-clone-resume'));
    await waitFor(() => expect(mockClient.post).toHaveBeenCalledWith('/employee-clones/clone-2/resume'));
  });

  it('非 ADMIN 深链显示 403 说明，不渲染面板', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });
    renderCockpit('/workbench?view=cockpit&section=org');
    expect(await screen.findByTestId('cockpit-forbidden')).toBeTruthy();
    expect(screen.queryByTestId('cockpit-org')).toBeNull();
  });
});
