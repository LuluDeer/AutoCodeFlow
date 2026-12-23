/**
 * P1.5 工作台驾驶舱（单测 / 内存替身）：
 * URL section、四面板渲染、独立错误、筛选/空态。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** R11 四档视口：只按 max-width 回答 matchMedia，卸载时恢复真实实现。 */
function installViewport(width: number): () => void {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    const matches = max ? width <= Number(max[1]) : false;
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
  return () => { window.matchMedia = original; };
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

/** SLA 相对当前时刻生成：固定日期会随时间变成「已超时」，让断言变成定时炸弹。 */
const minutesFromNow = (minutes: number): string =>
  new Date(Date.now() + minutes * 60_000).toISOString();

const decisionRows = [
  {
    id: 'decision-1',
    employeeId: 'emp-1',
    cloneId: 'clone-1',
    kind: 'fact',
    status: 'proposed',
    question: '是否覆盖客户预算？',
    slaAt: minutesFromNow(90),
    createdAt: '2026-12-14T18:00:00.000Z',
  },
  {
    id: 'decision-2',
    employeeId: 'emp-1',
    cloneId: 'clone-1',
    kind: 'strategy',
    status: 'proposed',
    question: '是否采用新口径？',
    slaAt: minutesFromNow(30),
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

  it('clones race guard: employee dropdown survives a later clones request', async () => {
    const employeesRequest = deferred<Awaited<ReturnType<typeof employeesApi.list>>>();
    mockEmployeeList.mockReturnValueOnce(employeesRequest.promise);

    renderCockpit('/workbench?view=cockpit&section=clones&employeeId=emp-1');

    // 两个 effect 都已发出请求：employees 领取 seq=1，clones 随后领取 seq=2。
    await waitFor(() => expect(mockEmployeeList).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockClient.get).toHaveBeenCalledWith('/employees/emp-1/clones'));

    // 员工响应晚于序号推进才返回；旧实现这里会被 isLatest(1) 丢弃。
    await act(async () => {
      employeesRequest.resolve({
        items: [employee('emp-1', '小语'), employee('emp-2', '周报员工')],
        total: 2,
      });
    });

    const selector = screen.getByTestId('cockpit-clone-employee');
    fireEvent.mouseDown(selector.querySelector('.ant-select-selector, .ant-select-content') ?? selector);
    expect(await screen.findByText(
      '小语 · 报表自动化', { selector: '.ant-select-item-option-content' },
    )).toBeTruthy();
  });

  it('decisions race guard: employee dropdown survives a later decisions request', async () => {
    const employeesRequest = deferred<Awaited<ReturnType<typeof employeesApi.list>>>();
    mockEmployeeList.mockReturnValueOnce(employeesRequest.promise);

    renderCockpit('/workbench?view=cockpit&section=decisions');

    await waitFor(() => expect(mockEmployeeList).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockDecisions).toHaveBeenCalled());

    await act(async () => {
      employeesRequest.resolve({
        items: [employee('emp-1', '小语'), employee('emp-2', '周报员工')],
        total: 2,
      });
    });

    const selector = screen.getByTestId('cockpit-decision-employee-filter');
    fireEvent.mouseDown(selector.querySelector('.ant-select-selector, .ant-select-content') ?? selector);
    expect(await screen.findByText(
      '小语 · 报表自动化', { selector: '.ant-select-item-option-content' },
    )).toBeTruthy();
  });

  it('work items race guard: employee dropdown survives a later work-items request', async () => {
    const employeesRequest = deferred<Awaited<ReturnType<typeof employeesApi.list>>>();
    mockEmployeeList.mockReturnValueOnce(employeesRequest.promise);

    renderCockpit('/workbench?view=cockpit&section=work-items');

    await waitFor(() => expect(mockEmployeeList).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockWorkItems).toHaveBeenCalledWith('', { page: 1, pageSize: 20 }));

    await act(async () => {
      employeesRequest.resolve({
        items: [employee('emp-1', '小语'), employee('emp-2', '周报员工')],
        total: 2,
      });
    });

    const selector = screen.getByTestId('cockpit-work-employee');
    fireEvent.mouseDown(selector.querySelector('.ant-select-selector, .ant-select-content') ?? selector);
    expect(await screen.findByText(
      '小语 · 报表自动化', { selector: '.ant-select-item-option-content' },
    )).toBeTruthy();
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

  it('R11-D1 断点切换：1440 左导航 / 1024 横向 tab / 760+375 Select', async () => {
    const cases = [
      { width: 1440, present: 'cockpit-section-nav', absent: ['cockpit-section-tabs', 'cockpit-section-select'] },
      { width: 1024, present: 'cockpit-section-tabs', absent: ['cockpit-section-nav', 'cockpit-section-select'] },
      { width: 760, present: 'cockpit-section-select', absent: ['cockpit-section-nav', 'cockpit-section-tabs'] },
      { width: 375, present: 'cockpit-section-select', absent: ['cockpit-section-nav', 'cockpit-section-tabs'] },
    ];
    for (const item of cases) {
      cleanup();
      const restore = installViewport(item.width);
      try {
        renderCockpit('/workbench?view=cockpit&employeeId=emp-1');
        expect(await screen.findByTestId('cockpit-main')).toBeTruthy();
        expect(screen.getByTestId(item.present)).toBeTruthy();
        for (const id of item.absent) expect(screen.queryByTestId(id)).toBeNull();
        if (item.width === 375) {
          // D3：antd v6 无 .ant-select-selector，触控高度直接钉在触发区根节点。
          expect(screen.getByTestId('cockpit-section-select').style.minHeight)
            .toBe('var(--acf-touch-target)');
        }
      } finally {
        restore();
      }
    }
  });

  it('R11-D2 移动端克隆台账转卡片：关键字段与操作可达，且无 antd Table', async () => {
    const restore = installViewport(375);
    try {
      renderCockpit('/workbench?view=cockpit&section=clones&employeeId=emp-1');
      expect(await screen.findByTestId('cockpit-clone-mobile-cards')).toBeTruthy();
      expect(screen.getAllByTestId('cockpit-clone-mobile-card')).toHaveLength(2);
      expect(screen.getAllByTestId('cockpit-clone-mobile-status').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('cockpit-clone-decisions').length).toBeGreaterThan(0);
      expect(screen.getByTestId('cockpit-clone-mobile-cards').textContent).toContain('alice');
      expect(screen.getAllByTestId('cockpit-clone-detail').length).toBeGreaterThan(0);
      expect(document.querySelector('[data-testid="cockpit-clones-frame"] .ant-table')).toBeNull();
    } finally {
      restore();
    }
  });

  it('R11-D2 移动端待裁决转卡片：问题/状态/SLA/处理按钮均可达', async () => {
    const restore = installViewport(375);
    let captured = '';
    try {
      renderCockpit(
        '/workbench?view=cockpit&section=decisions',
        (value) => { captured = value.search; },
      );
      expect(await screen.findByTestId('cockpit-decision-mobile-cards')).toBeTruthy();
      expect(screen.getAllByTestId('cockpit-decision-mobile-card')).toHaveLength(2);
      expect(screen.getAllByTestId('cockpit-decision-mobile-question')[0].textContent)
        .toContain('是否');
      expect(screen.getAllByTestId('cockpit-decision-mobile-status').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('cockpit-decision-mobile-sla').length).toBeGreaterThan(0);
      expect(document.querySelector('[data-testid="cockpit-decisions-frame"] .ant-table')).toBeNull();
      fireEvent.click(screen.getAllByTestId('cockpit-decision-mobile-handle')[0]);
      await waitFor(() => expect(captured).toContain('decisionId='));
    } finally {
      restore();
    }
  });

  it('R11-D1/D2/D3 布局 CSS：≤1024 纵向堆叠、≤768 主区满宽与 Select 44px', () => {
    const css = readFileSync(
      join(__dirname, '../workbench/cockpit/cockpit-responsive.css'), 'utf8',
    );
    const tablet = css.slice(css.indexOf('@media (max-width: 1024px)'));
    expect(tablet).toContain('flex-direction: column');
    expect(tablet).toMatch(/\.cockpit-main\s*\{[^}]*width:\s*100%/);
    const mobile = css.slice(css.indexOf('@media (max-width: 768px)'));
    expect(mobile).toMatch(/\.cockpit-nav-select\s*\{[^}]*min-height:\s*var\(--acf-touch-target\)/);
    expect(mobile).toMatch(/\.cockpit-page\s*\{[^}]*padding:\s*var\(--acf-space-3\)/);
  });
});
