/**
 * P3-UI · 员工详情「组织」只读面板测试（内存替身）。
 *
 * 覆盖：加载 / 主管卡片 + 直接下级 + 组织树正常渲染 / 空态 / 错误态 + 重试 /
 * 级别与员工状态 Tag 映射。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmployeeOrgTab from '../EmployeeOrgTab';
import {
  getEmployeeOrgTree,
  getEmployeeReports,
  type EmployeeOrgTree,
  type EmployeeSummary,
} from '../../../api/employees';

vi.mock('../../../api/employees', () => ({
  getEmployeeOrgTree: vi.fn(),
  getEmployeeReports: vi.fn(),
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（既有页面测试先例）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const mockedTree = vi.mocked(getEmployeeOrgTree);
const mockedReports = vi.mocked(getEmployeeReports);

const BOSS = {
  id: 'boss',
  name: '王主管',
  title: '运营主管',
  grade: 'L2',
  status: 'published',
  managerId: null,
  directReportCount: 2,
} as const;

const EMP_1 = {
  id: 'emp-1',
  name: '日报员工',
  title: '报表自动化',
  grade: 'L1',
  status: 'draft',
  managerId: 'boss',
  directReportCount: 0,
} as const;

const EMP_2 = {
  id: 'emp-2',
  name: '周报员工',
  title: '周报自动化',
  grade: 'L1',
  status: 'published',
  managerId: 'boss',
  directReportCount: 1,
} as const;

const EMP_3 = {
  id: 'emp-3',
  name: '月报员工',
  title: '月报自动化',
  grade: 'L1',
  status: 'archived',
  managerId: 'emp-2',
  directReportCount: 0,
} as const;

const TREE: EmployeeOrgTree = {
  nodes: [BOSS, EMP_1, EMP_2, EMP_3],
  roots: ['boss'],
};

function summaryOf(
  node: Pick<EmployeeOrgTree['nodes'][number], 'id' | 'name' | 'title' | 'grade' | 'status'>,
): EmployeeSummary {
  return {
    id: node.id,
    name: node.name,
    title: node.title,
    grade: node.grade,
    status: node.status,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-08T08:00:00.000Z',
  };
}

function renderOrg(props: { employeeId?: string; managerId?: string | null } = {}) {
  return render(
    <MemoryRouter>
      <EmployeeOrgTab
        employeeId={props.employeeId ?? 'emp-1'}
        managerId={props.managerId === undefined ? 'boss' : props.managerId}
      />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockedTree.mockReset();
  mockedReports.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('EmployeeOrgTab（P3-UI · 组织只读）', () => {
  it('加载态：请求在途渲染骨架，不渲染树与表格', () => {
    mockedTree.mockReturnValue(new Promise<EmployeeOrgTree>(() => undefined));
    mockedReports.mockReturnValue(new Promise<EmployeeSummary[]>(() => undefined));

    renderOrg();

    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByTestId('org-tree')).toBeNull();
  });

  it('正常渲染：主管卡片 + 直接下级表 + 组织树，级别/状态 Tag 映射正确', async () => {
    mockedTree.mockResolvedValue(TREE);
    mockedReports.mockResolvedValue([summaryOf(EMP_1), summaryOf(EMP_2)]);

    renderOrg();

    const supervisorCard = await screen.findByTestId('org-supervisor-card');
    expect(mockedTree).toHaveBeenCalledTimes(1);
    expect(mockedReports).toHaveBeenCalledWith('emp-1');
    expect(within(supervisorCard).getByText('王主管')).toBeTruthy();
    expect(within(supervisorCard).getByText('L2 主管')).toBeTruthy();
    expect(within(supervisorCard).getByText('已发布')).toBeTruthy();

    const table = screen.getByTestId('org-reports-table');
    expect(within(table).getByText('日报员工')).toBeTruthy();
    expect(within(table).getByText('周报员工')).toBeTruthy();
    expect(within(table).getByText('草稿')).toBeTruthy();
    // 直接下级数来自组织树节点（emp-1=0 / emp-2=1）。
    const rows = within(table).getAllByRole('row');
    const emp1Row = rows.find((row) => row.textContent?.includes('日报员工'))!;
    const emp2Row = rows.find((row) => row.textContent?.includes('周报员工'))!;
    expect(emp1Row.textContent).toContain('0');
    expect(emp2Row.textContent).toContain('1');

    // 组织树默认展开根节点：根 + 两个直接下级可见。
    expect(screen.getByTestId('org-tree')).toBeTruthy();
    expect(screen.getAllByTestId('org-tree-node').length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText('L1 执行').length).toBeGreaterThanOrEqual(2);
  });

  it('无主管：managerId=null 显示「无主管」', async () => {
    mockedTree.mockResolvedValue(TREE);
    mockedReports.mockResolvedValue([]);

    renderOrg({ managerId: null });

    expect(await screen.findByTestId('org-no-supervisor')).toBeTruthy();
    expect(screen.getByText('无主管')).toBeTruthy();
  });

  it('空态：无组织关系时三个区块均有说明与出口', async () => {
    mockedTree.mockResolvedValue({ nodes: [], roots: [] });
    mockedReports.mockResolvedValue([]);

    renderOrg({ managerId: null });

    expect(await screen.findByTestId('org-no-supervisor')).toBeTruthy();
    expect(screen.getByTestId('org-reports-empty')).toBeTruthy();
    expect(screen.getByText('暂无直接下级')).toBeTruthy();
    expect(screen.getByTestId('org-tree-empty')).toBeTruthy();
    expect(screen.getByText('暂无组织关系')).toBeTruthy();
    expect(screen.queryByTestId('org-tree')).toBeNull();
  });

  it('错误态：StateError + 重试后恢复', async () => {
    mockedTree
      .mockRejectedValueOnce(new Error('org down'))
      .mockResolvedValueOnce(TREE);
    mockedReports
      .mockRejectedValueOnce(new Error('org down'))
      .mockResolvedValueOnce([summaryOf(EMP_1)]);

    renderOrg();

    const errorBlock = await screen.findByTestId('state-error');
    fireEvent.click(
      Array.from(errorBlock.querySelectorAll('button')).find((button) =>
        /重\s*试|Retry/.test(button.textContent ?? ''),
      )!,
    );

    expect(await screen.findByTestId('org-supervisor-card')).toBeTruthy();
    expect(mockedTree).toHaveBeenCalledTimes(2);
    expect(mockedReports).toHaveBeenCalledTimes(2);
  });
});
